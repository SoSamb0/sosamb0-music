//! Monkey's Audio (.ape), decoded with ape-decoder (bit-exact with the reference decoder).

use ape_decoder::ApeDecoder;
use symphonia::core::io::MediaSource;

use super::{Native, NativeInfo};

pub struct Ape {
    dec: ApeDecoder<Box<dyn MediaSource>>,
    info: NativeInfo,
    next_frame: u32,
    bytes: usize,
    big_endian: bool,
    float: bool,
    signed8: bool,
}

impl Ape {
    pub fn open(source: Box<dyn MediaSource>) -> Result<Ape, String> {
        let dec = ApeDecoder::new(source).map_err(|e| format!("ape: {e}"))?;
        let i = dec.info();
        if !matches!(i.bits_per_sample, 8 | 16 | 24 | 32) || i.channels == 0 {
            return Err(format!("ape: unsupported {} bit / {} channel file", i.bits_per_sample, i.channels));
        }
        let info = NativeInfo {
            codec: "APE".into(),
            rate: i.sample_rate,
            channels: i.channels,
            bits: (!i.is_floating_point).then_some(u32::from(i.bits_per_sample)),
            frames: Some(i.total_samples),
        };
        let (bytes, big_endian, float, signed8) =
            (usize::from(i.bits_per_sample / 8), i.is_big_endian, i.is_floating_point, i.is_signed_8bit);
        Ok(Ape { dec, info, next_frame: 0, bytes, big_endian, float, signed8 })
    }

    fn sample(&self, b: &[u8]) -> f64 {
        let mut le = [0u8; 4];
        le[..b.len()].copy_from_slice(b);
        if self.big_endian {
            le[..b.len()].reverse();
        }
        match self.bytes {
            // 8-bit WAV data is unsigned unless the file says otherwise.
            1 if self.signed8 => f64::from(le[0] as i8) / 128.0,
            1 => (f64::from(le[0]) - 128.0) / 128.0,
            2 => f64::from(i16::from_le_bytes([le[0], le[1]])) / 32_768.0,
            3 => f64::from(i32::from_le_bytes([0, le[0], le[1], le[2]]) >> 8) / 8_388_608.0,
            _ if self.float => f64::from(f32::from_le_bytes(le)),
            _ => f64::from(i32::from_le_bytes(le)) / 2_147_483_648.0,
        }
    }
}

impl Native for Ape {
    fn info(&self) -> &NativeInfo {
        &self.info
    }

    fn read(&mut self, out: &mut Vec<f64>) -> Result<usize, String> {
        if self.next_frame >= self.dec.total_frames() {
            return Ok(0);
        }
        let pcm = self.dec.decode_frame(self.next_frame).map_err(|e| format!("ape: {e}"))?;
        self.next_frame += 1;
        out.extend(pcm.chunks_exact(self.bytes).map(|b| self.sample(b)));
        Ok(pcm.len() / self.bytes / usize::from(self.info.channels))
    }

    fn seek(&mut self, frame: u64) -> Result<u64, String> {
        let r = self.dec.seek(frame).map_err(|e| format!("ape: {e}"))?;
        self.next_frame = r.frame_index;
        Ok(r.actual_sample - u64::from(r.skip_samples))
    }
}
