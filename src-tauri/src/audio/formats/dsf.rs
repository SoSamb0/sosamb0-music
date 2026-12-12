//! DSD in DSF files, converted to PCM: a long linear-phase low-pass filter run at the DSD rate,
//! keeping every 16th (DSD64) to 128th (DSD512) sample, which gives 176.4 kHz (192 kHz for the
//! 48 kHz family). The filter is evaluated 8 bits at a time from lookup tables, the usual way to
//! make DSD conversion cheap.

use std::io::{Read, Seek, SeekFrom};
use std::sync::Arc;

use symphonia::core::io::MediaSource;

use super::{Native, NativeInfo};

/// Kept up to here; the noise DSD shapes into the ultrasonic range is removed above it.
const PASS_HZ: f64 = 30_000.0;
/// Fully attenuated (100 dB) from here.
const STOP_HZ: f64 = 54_000.0;
const STOP_DB: f64 = 100.0;

pub struct Dsf {
    source: Box<dyn MediaSource>,
    info: NativeInfo,
    data_start: u64,
    block: usize,
    /// DSD samples per channel in the file.
    samples: u64,
    lsb_first: bool,
    /// DSD bytes per output sample.
    step: usize,
    filter: Arc<Filter>,
    chans: Vec<Channel>,
    /// The next block group to read.
    group: u64,
    raw: Vec<u8>,
    planes: Vec<Vec<f64>>,
}

/// One channel's filter history: the last `taps / 8` bytes, newest first, stored twice so a
/// contiguous window always exists.
struct Channel {
    hist: Vec<u8>,
    pos: usize,
    phase: usize,
}

/// `tables[j][byte]`: the filter's response to that byte at a delay of `j` bytes.
struct Filter {
    tables: Vec<[f64; 256]>,
}

impl Filter {
    fn new(dsd_rate: u32) -> Filter {
        let fs = f64::from(dsd_rate);
        // Kaiser window design (Oppenheim & Schafer).
        let beta = 0.1102 * (STOP_DB - 8.7);
        let width = 2.0 * std::f64::consts::PI * (STOP_HZ - PASS_HZ) / fs;
        let n = (((STOP_DB - 8.0) / (2.285 * width)).ceil() as usize).div_ceil(8) * 8;
        let fc = (PASS_HZ + STOP_HZ) / 2.0 / fs;
        let mid = (n - 1) as f64 / 2.0;
        let i0b = bessel_i0(beta);
        let mut h: Vec<f64> = (0..n)
            .map(|k| {
                let x = k as f64 - mid;
                let sinc = if x == 0.0 { 2.0 * fc } else { (2.0 * std::f64::consts::PI * fc * x).sin() / (std::f64::consts::PI * x) };
                let r = 2.0 * k as f64 / (n - 1) as f64 - 1.0;
                sinc * bessel_i0(beta * (1.0 - r * r).max(0.0).sqrt()) / i0b
            })
            .collect();
        // Unity gain at DC: a constant DSD stream of ones comes out as 1.0.
        let sum: f64 = h.iter().sum();
        h.iter_mut().for_each(|v| *v /= sum);

        // Bit b of the byte at delay j is the sample at delay 8j + b: the least significant bit
        // is the newest of the eight (bytes are kept most-significant-bit-first in time).
        let tables = (0..n / 8)
            .map(|j| {
                let mut t = [0.0; 256];
                for (byte, out) in t.iter_mut().enumerate() {
                    *out = (0..8).map(|b| if byte >> b & 1 == 1 { h[8 * j + b] } else { -h[8 * j + b] }).sum();
                }
                t
            })
            .collect();
        Filter { tables }
    }
}

fn bessel_i0(x: f64) -> f64 {
    let (mut sum, mut term, mut k) = (1.0, 1.0, 1.0);
    while term > sum * 1e-17 {
        term *= (x / (2.0 * k)) * (x / (2.0 * k));
        sum += term;
        k += 1.0;
    }
    sum
}

/// DSD silence: an idle pattern that averages to zero.
const IDLE: u8 = 0x69;

impl Channel {
    fn new(len: usize) -> Channel {
        Channel { hist: vec![IDLE; 2 * len], pos: 0, phase: 0 }
    }
}

fn reverse_bits(b: u8) -> u8 {
    b.reverse_bits()
}

fn read_u32(r: &mut impl Read) -> std::io::Result<u32> {
    let mut b = [0; 4];
    r.read_exact(&mut b)?;
    Ok(u32::from_le_bytes(b))
}

fn read_u64(r: &mut impl Read) -> std::io::Result<u64> {
    let mut b = [0; 8];
    r.read_exact(&mut b)?;
    Ok(u64::from_le_bytes(b))
}

impl Dsf {
    pub fn open(mut source: Box<dyn MediaSource>) -> Result<Dsf, String> {
        let io = |e: std::io::Error| format!("dsf: {e}");
        let mut id = [0u8; 4];
        source.read_exact(&mut id).map_err(io)?;
        let dsd_size = read_u64(&mut source).map_err(io)?;
        if &id != b"DSD " || dsd_size < 28 {
            return Err("dsf: not a DSF file".into());
        }
        source.seek(SeekFrom::Start(dsd_size)).map_err(io)?;

        source.read_exact(&mut id).map_err(io)?;
        let fmt_size = read_u64(&mut source).map_err(io)?;
        if &id != b"fmt " || fmt_size < 52 {
            return Err("dsf: missing fmt chunk".into());
        }
        let _version = read_u32(&mut source).map_err(io)?;
        let format_id = read_u32(&mut source).map_err(io)?;
        let _channel_type = read_u32(&mut source).map_err(io)?;
        let channels = read_u32(&mut source).map_err(io)?;
        let rate = read_u32(&mut source).map_err(io)?;
        let bits = read_u32(&mut source).map_err(io)?;
        let samples = read_u64(&mut source).map_err(io)?;
        let block = read_u32(&mut source).map_err(io)? as usize;
        if format_id != 0 {
            return Err("dsf: compressed DSD is not supported".into());
        }
        if !(1..=8).contains(&channels) || !(bits == 1 || bits == 8) || block == 0 || block > 1 << 20 {
            return Err(format!("dsf: unsupported layout ({channels} ch, {bits} bit, block {block})"));
        }

        // The 44.1 kHz family plays at 176.4 kHz, the 48 kHz family at 192 kHz.
        let out_rate = if rate % 44_100 == 0 { 176_400 } else { 192_000 };
        if rate % out_rate != 0 || (rate / out_rate) % 8 != 0 {
            return Err(format!("dsf: unsupported DSD rate {rate} Hz"));
        }
        let step = (rate / out_rate / 8) as usize;

        source.seek(SeekFrom::Start(dsd_size + fmt_size)).map_err(io)?;
        source.read_exact(&mut id).map_err(io)?;
        let _data_size = read_u64(&mut source).map_err(io)?;
        if &id != b"data" {
            return Err("dsf: missing data chunk".into());
        }
        let data_start = dsd_size + fmt_size + 12;

        let filter = Arc::new(Filter::new(rate));
        let taps_bytes = filter.tables.len();
        let info = NativeInfo {
            codec: format!("DSD{}", rate / 44_100),
            rate: out_rate,
            channels: channels as u16,
            bits: None,
            frames: Some(samples / (8 * step as u64)),
        };
        Ok(Dsf {
            source,
            info,
            data_start,
            block,
            samples,
            lsb_first: bits == 1,
            step,
            filter,
            chans: (0..channels).map(|_| Channel::new(taps_bytes)).collect(),
            group: 0,
            raw: vec![0; block * channels as usize],
            planes: vec![Vec::new(); channels as usize],
        })
    }

    /// Bytes of real DSD data per channel in block group `g` (the last one is padded).
    fn valid_bytes(&self, g: u64) -> usize {
        let total = self.samples.div_ceil(8);
        let start = g * self.block as u64;
        total.saturating_sub(start).min(self.block as u64) as usize
    }

    fn reset_channels(&mut self) {
        let len = self.filter.tables.len();
        for c in &mut self.chans {
            *c = Channel::new(len);
        }
    }

    /// Feed one channel's bytes through the filter, appending a sample per `step` bytes.
    fn run(filter: &Filter, ch: &mut Channel, bytes: &[u8], lsb_first: bool, step: usize, out: &mut Vec<f64>) {
        let len = filter.tables.len();
        for &raw in bytes {
            let b = if lsb_first { reverse_bits(raw) } else { raw };
            // Newest byte goes in front: write it at pos and pos + len, then window = hist[pos..pos + len].
            ch.pos = if ch.pos == 0 { len - 1 } else { ch.pos - 1 };
            ch.hist[ch.pos] = b;
            ch.hist[ch.pos + len] = b;
            ch.phase += 1;
            if ch.phase == step {
                ch.phase = 0;
                let window = &ch.hist[ch.pos..ch.pos + len];
                let mut acc = 0.0;
                for (t, &v) in filter.tables.iter().zip(window) {
                    acc += t[v as usize];
                }
                out.push(acc);
            }
        }
    }
}

impl Native for Dsf {
    fn info(&self) -> &NativeInfo {
        &self.info
    }

    fn read(&mut self, out: &mut Vec<f64>) -> Result<usize, String> {
        let valid = self.valid_bytes(self.group);
        if valid == 0 {
            return Ok(0);
        }
        let n = self.chans.len();
        let pos = self.data_start + self.group * (self.block * n) as u64;
        self.source.seek(SeekFrom::Start(pos)).map_err(|e| format!("dsf: {e}"))?;
        self.source.read_exact(&mut self.raw).map_err(|e| format!("dsf: {e}"))?;
        self.group += 1;

        for (c, ch) in self.chans.iter_mut().enumerate() {
            let plane = &mut self.planes[c];
            plane.clear();
            let bytes = &self.raw[c * self.block..c * self.block + valid];
            Dsf::run(&self.filter, ch, bytes, self.lsb_first, self.step, plane);
        }
        let frames = self.planes.iter().map(Vec::len).min().unwrap_or(0);
        out.reserve(frames * n);
        for i in 0..frames {
            out.extend(self.planes.iter().map(|p| p[i]));
        }
        Ok(frames)
    }

    fn seek(&mut self, frame: u64) -> Result<u64, String> {
        // Start a little early so the filter has history by the time `frame` comes out.
        let warmup = self.filter.tables.len() as u64;
        let byte = (frame * self.step as u64).saturating_sub(warmup);
        self.group = byte / self.block as u64;
        self.reset_channels();
        Ok(self.group * self.block as u64 / self.step as u64)
    }
}
