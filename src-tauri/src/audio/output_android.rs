//! AAudio output backend for Android.
//!
//! Quality choices:
//! - 32-bit float samples. Android's mixer works in float, so a 24-bit source reaches it without
//!   truncation and without dither.
//! - The stream runs at the device's native rate. Asking for the track's rate would make Android
//!   resample inside its mixer with whatever quality the phone ships; leaving the rate to the
//!   engine means our own resampler is used when the rates differ, and nothing at all when they
//!   match.
//! - Usage "media" / content "music" (AAudio's defaults), power-saving mode (large buffer, the CPU sleeps between
//!   writes). Latency does not matter for music; the position is corrected for it below.
//!
//! That path goes through the Android mixer, so it is never bit-perfect; the engine reports it as
//! shared (`exclusive: false`).
//!
//! "Exclusive" mode is bit-perfect to a USB DAC (Android 14 and newer): `MediaBridge` asks Android
//! to give this app's music a mixer that passes it through untouched (`setPreferredMixerAttributes`
//! with `MIXER_BEHAVIOR_BIT_PERFECT`), and the stream opens on the DAC at the track's own rate, in
//! the DAC's integer format. If that is not possible the shared path is used, with a note saying why.
//!
//! The thread mirrors `output.rs`: blocking writes from the ring, the same fades for pause and
//! flush, and the same `OutShared` reporting.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use crossbeam_channel::{Receiver, RecvTimeoutError, Sender, TryRecvError};
use rtrb::Consumer;

use super::backend::{OutCmd, OutShared, CHANNELS};
use super::convert::{convert, GainRamp, Rng, SampleFmt};
use super::{DeviceFormat, DeviceInfo};

/// Length of the fade used for pause, seek and volume changes.
const FADE_SECS: f64 = 0.012;
/// How long a pause may wait for the device to play out the fade already in its buffer.
const DRAIN_LIMIT: Duration = Duration::from_millis(600);

/// Minimal safe wrapper over the AAudio C API (only what this backend needs).
mod aaudio {
    use std::ffi::{c_void, CStr};
    use std::ptr;

    use ndk_sys as ffi;

    /// An AAudio error code.
    #[derive(Debug, Clone, Copy)]
    pub struct Error(pub i32);

    impl Error {
        pub const TIMEOUT: Error = Error(ffi::AAUDIO_ERROR_TIMEOUT);

        pub fn text(self) -> String {
            let text = unsafe { ffi::AAudio_convertResultToText(self.0) };
            if text.is_null() {
                return format!("AAudio error {}", self.0);
            }
            unsafe { CStr::from_ptr(text) }.to_string_lossy().into_owned()
        }
    }

    fn check(result: i32) -> Result<i32, Error> {
        if result < 0 { Err(Error(result)) } else { Ok(result) }
    }

    pub struct Stream(*mut ffi::AAudioStream);

    // The stream is only ever used from the output thread that opened it.
    unsafe impl Send for Stream {}

    impl Stream {
        /// Shared-mode float output at the device's own rate, on the power-saving path.
        pub fn open_output(channels: i32) -> Result<Stream, Error> {
            Self::open(channels, ffi::AAUDIO_FORMAT_PCM_FLOAT as i32, None)
        }

        /// Output on one device at a fixed rate and format: the bit-perfect path to a USB DAC.
        pub fn open_direct(channels: i32, format: i32, device_id: i32, rate: i32) -> Result<Stream, Error> {
            Self::open(channels, format, Some((device_id, rate)))
        }

        fn open(channels: i32, format: i32, direct: Option<(i32, i32)>) -> Result<Stream, Error> {
            unsafe {
                let mut builder = ptr::null_mut();
                check(ffi::AAudio_createStreamBuilder(&mut builder))?;
                ffi::AAudioStreamBuilder_setDirection(builder, ffi::AAUDIO_DIRECTION_OUTPUT as i32);
                ffi::AAudioStreamBuilder_setFormat(builder, format);
                ffi::AAudioStreamBuilder_setChannelCount(builder, channels);
                ffi::AAudioStreamBuilder_setSharingMode(builder, ffi::AAUDIO_SHARING_MODE_SHARED as i32);
                ffi::AAudioStreamBuilder_setUsage(builder, ffi::AAUDIO_USAGE_MEDIA as i32);
                ffi::AAudioStreamBuilder_setContentType(builder, ffi::AAUDIO_CONTENT_TYPE_MUSIC as i32);
                match direct {
                    // The bit-perfect mixer is chosen for a plain media stream of exactly its format.
                    Some((device_id, rate)) => {
                        ffi::AAudioStreamBuilder_setDeviceId(builder, device_id);
                        ffi::AAudioStreamBuilder_setSampleRate(builder, rate);
                        ffi::AAudioStreamBuilder_setPerformanceMode(builder, ffi::AAUDIO_PERFORMANCE_MODE_NONE as i32);
                    }
                    None => ffi::AAudioStreamBuilder_setPerformanceMode(
                        builder,
                        ffi::AAUDIO_PERFORMANCE_MODE_POWER_SAVING as i32,
                    ),
                }
                let mut stream = ptr::null_mut();
                let result = ffi::AAudioStreamBuilder_openStream(builder, &mut stream);
                ffi::AAudioStreamBuilder_delete(builder);
                check(result)?;
                Ok(Stream(stream))
            }
        }

        pub fn format(&self) -> i32 {
            unsafe { ffi::AAudioStream_getFormat(self.0) }
        }

        pub fn is_float(&self) -> bool {
            self.format() == ffi::AAUDIO_FORMAT_PCM_FLOAT as i32
        }

        pub fn channel_count(&self) -> i32 {
            unsafe { ffi::AAudioStream_getChannelCount(self.0) }
        }

        pub fn sample_rate(&self) -> i32 {
            unsafe { ffi::AAudioStream_getSampleRate(self.0) }
        }

        pub fn frames_per_burst(&self) -> i32 {
            unsafe { ffi::AAudioStream_getFramesPerBurst(self.0) }
        }

        pub fn frames_written(&self) -> i64 {
            unsafe { ffi::AAudioStream_getFramesWritten(self.0) }
        }

        pub fn frames_read(&self) -> i64 {
            unsafe { ffi::AAudioStream_getFramesRead(self.0) }
        }

        pub fn start(&self) -> Result<(), Error> {
            check(unsafe { ffi::AAudioStream_requestStart(self.0) }).map(drop)
        }

        pub fn pause(&self) -> Result<(), Error> {
            check(unsafe { ffi::AAudioStream_requestPause(self.0) }).map(drop)
        }

        pub fn flush(&self) -> Result<(), Error> {
            check(unsafe { ffi::AAudioStream_requestFlush(self.0) }).map(drop)
        }

        /// Write `frames` frames of samples in the stream's format, blocking up to `timeout_ns`.
        /// Returns the frames written.
        pub fn write(&self, bytes: &[u8], frames: usize, timeout_ns: i64) -> Result<usize, Error> {
            let n = check(unsafe {
                ffi::AAudioStream_write(self.0, bytes.as_ptr() as *const c_void, frames as i32, timeout_ns)
            })?;
            Ok(n as usize)
        }
    }

    impl Drop for Stream {
        fn drop(&mut self) {
            unsafe { ffi::AAudioStream_close(self.0) };
        }
    }
}

use aaudio::Error as AudioError;

struct Stream {
    stream: aaudio::Stream,
    rate: u32,
    /// Frames handed to `write` per call: a couple of bursts.
    chunk: usize,
    samples: Vec<f64>,
    bytes: Vec<u8>,
    fmt: SampleFmt,
    /// Opened on the bit-perfect mixer; it is handed back when the stream closes.
    bit_perfect: bool,
}

impl Drop for Stream {
    fn drop(&mut self) {
        if self.bit_perfect {
            crate::android_media::bit_perfect_close();
        }
    }
}

impl Stream {
    /// Frames written to the device but not yet played.
    fn in_device(&self) -> u64 {
        (self.stream.frames_written() - self.stream.frames_read()).max(0) as u64
    }
}

enum Pending {
    Pause { reply: Sender<()>, since: Option<Instant> },
    Flush { fade_in: bool, reply: Sender<()> },
}

pub fn spawn(consumer: Consumer<f64>, shared: Arc<OutShared>) -> Sender<OutCmd> {
    let (tx, rx) = crossbeam_channel::unbounded();
    std::thread::Builder::new()
        .name("lumen-output".into())
        .spawn(move || Output::new(consumer, shared, rx).run())
        .expect("spawn output thread");
    tx
}

struct Output {
    consumer: Consumer<f64>,
    shared: Arc<OutShared>,
    rx: Receiver<OutCmd>,
    stream: Option<Stream>,
    running: bool,
    fade_out: bool,
    pending: Option<Pending>,
    gain: GainRamp,
    /// Real (non-silence) frames written since the last flush.
    written: u64,
    rng: Rng,
}

impl Output {
    fn new(consumer: Consumer<f64>, shared: Arc<OutShared>, rx: Receiver<OutCmd>) -> Output {
        Output {
            consumer,
            shared,
            rx,
            stream: None,
            running: false,
            fade_out: false,
            pending: None,
            gain: GainRamp { current: 1.0, target: 1.0, step: 1.0 },
            written: 0,
            rng: Rng::new(),
        }
    }

    fn run(mut self) {
        loop {
            let cmd = if self.running {
                match self.rx.try_recv() {
                    Ok(c) => Some(c),
                    Err(TryRecvError::Empty) => None,
                    Err(TryRecvError::Disconnected) => return,
                }
            } else {
                match self.rx.recv_timeout(Duration::from_millis(100)) {
                    Ok(c) => Some(c),
                    Err(RecvTimeoutError::Timeout) => None,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            };
            if let Some(cmd) = cmd {
                self.handle(cmd);
                continue;
            }
            if self.running {
                if let Err(e) = self.render() {
                    eprintln!("lumen: output device failed: {}", e.text());
                    self.stop_stream();
                    self.stream = None;
                    self.settle_pending();
                    self.shared.failed.store(true, Ordering::Release);
                }
            }
        }
    }

    fn handle(&mut self, cmd: OutCmd) {
        match cmd {
            OutCmd::Open { exclusive, rate, reply, .. } => {
                self.settle_pending();
                self.stop_stream();
                self.stream = None;
                let answer = open(exclusive, rate).map(|(stream, format)| {
                    self.gain.step = 1.0 / (FADE_SECS * stream.rate as f64);
                    self.stream = Some(stream);
                    self.gain.current = self.level();
                    format
                });
                let _ = reply.send(answer);
            }
            OutCmd::Start => {
                if let (Some(s), false) = (&self.stream, self.running) {
                    if s.stream.start().is_ok() {
                        self.running = true;
                    } else {
                        self.shared.failed.store(true, Ordering::Release);
                    }
                }
                self.fade_out = false;
            }
            OutCmd::Pause(reply) => {
                self.settle_pending();
                if self.running {
                    self.fade_out = true;
                    self.pending = Some(Pending::Pause { reply, since: None });
                } else {
                    let _ = reply.send(());
                }
            }
            OutCmd::Flush { fade_in, reply } => {
                self.settle_pending();
                if self.running && self.gain.current > 0.0 {
                    self.fade_out = true;
                    self.pending = Some(Pending::Flush { fade_in, reply });
                } else {
                    self.discard(fade_in);
                    let _ = reply.send(());
                }
            }
            OutCmd::Close => {
                self.settle_pending();
                self.stop_stream();
                self.stream = None;
            }
            OutCmd::ListDevices(reply) => {
                // Android routes output itself (speaker, wired, Bluetooth, USB) and the route
                // follows what is plugged in, so there is only the system default.
                let _ = reply.send(vec![DeviceInfo {
                    id: String::new(),
                    name: crate::i18n::tr("Системный вывод", "System output").into(),
                    is_default: true,
                }]);
            }
        }
    }

    fn stop_stream(&mut self) {
        if let (Some(s), true) = (&self.stream, self.running) {
            let _ = s.stream.pause();
        }
        self.running = false;
    }

    /// The player's volume, and on the bit-perfect path the phone's too: Android doesn't apply it
    /// there (see `android_media::system_gain`).
    fn level(&self) -> f64 {
        let volume = self.shared.volume();
        if self.stream.as_ref().is_some_and(|s| s.bit_perfect) {
            volume * crate::android_media::system_gain()
        } else {
            volume
        }
    }

    /// Drop everything queued in the ring and restart the play counter.
    fn discard(&mut self, fade_in: bool) {
        let n = self.consumer.slots();
        if let Ok(chunk) = self.consumer.read_chunk(n) {
            chunk.commit_all();
        }
        // A paused stream can drop its buffer too (only silence from the fade is left in it),
        // so the next sound starts immediately and the play counter stays exact.
        if let (Some(s), false) = (&self.stream, self.running) {
            let _ = s.stream.flush();
        }
        self.written = 0;
        self.shared.frames_played.store(0, Ordering::Release);
        self.shared.tap.lock().clear();
        self.fade_out = false;
        self.gain.current = if fade_in { 0.0 } else { self.level() };
    }

    /// Complete a pause or flush that was waiting for its fade-out.
    fn settle_pending(&mut self) {
        match self.pending.take() {
            Some(Pending::Pause { reply, .. }) => {
                self.stop_stream();
                self.fade_out = false;
                let _ = reply.send(());
            }
            Some(Pending::Flush { fade_in, reply }) => {
                self.discard(fade_in);
                let _ = reply.send(());
            }
            None => {}
        }
    }

    /// Report how much of the real audio the device has actually played. The buffer is large
    /// in power-saving mode, so counting written frames would run the clock (and lyrics) ahead.
    fn update_played(&self) {
        if let Some(s) = &self.stream {
            let played = self.written.saturating_sub(s.in_device());
            self.shared.frames_played.fetch_max(played, Ordering::AcqRel);
        }
    }

    /// Move one chunk from the ring to the device, blocking until it fits.
    fn render(&mut self) -> Result<(), AudioError> {
        let level = self.level();
        let Some(s) = &mut self.stream else {
            self.running = false;
            return Ok(());
        };
        let queued = self.consumer.slots() / CHANNELS;
        let frames = queued.min(s.chunk);
        self.gain.target = if self.fade_out { 0.0 } else { level };

        if frames > 0 {
            s.samples.clear();
            if let Ok(chunk) = self.consumer.read_chunk(frames * CHANNELS) {
                let (a, b) = chunk.as_slices();
                s.samples.extend_from_slice(a);
                s.samples.extend_from_slice(b);
                chunk.commit_all();
            }
            // Never wait for the visualiser: skip this chunk if the engine is reading.
            if let Some(mut tap) = self.shared.tap.try_lock() {
                tap.push(&s.samples);
            }
            s.bytes.resize(frames * CHANNELS * s.fmt.bytes(), 0);
            // Float is never dithered; integer output only when the engine says the samples are
            // not exact copies of the file, or the volume is not 100%.
            let dither = !s.fmt.is_float() && (self.shared.dither.load(Ordering::Relaxed) || !self.gain.is_unity());
            convert(
                &s.samples,
                &mut s.bytes,
                s.fmt,
                CHANNELS,
                &mut self.gain,
                if dither { Some(&mut self.rng) } else { None },
            );

            let frame_bytes = CHANNELS * s.fmt.bytes();
            let mut done = 0;
            while done < frames {
                // Blocks until there is room; the timeout only guards against a stuck device.
                let n = s.stream.write(&s.bytes[done * frame_bytes..], frames - done, 1_000_000_000)?;
                if n == 0 {
                    return Err(AudioError::TIMEOUT);
                }
                done += n;
            }
            self.written += frames as u64;
        } else {
            if self.fade_out {
                // Nothing is playing, so there is nothing to fade.
                self.gain.current = 0.0;
            }
            // Ring is empty: let the device play what it has instead of spinning.
            std::thread::sleep(Duration::from_millis(5));
        }
        self.update_played();

        if self.fade_out && self.gain.current <= 0.0 {
            let drained = self.stream.as_ref().is_none_or(|s| s.in_device() == 0);
            match &mut self.pending {
                // Let the fade itself be heard before the stream stops, or the pause would cut
                // the music mid-buffer and the rest of it would play after resuming.
                Some(Pending::Pause { since, .. }) if !drained => {
                    let started = *since.get_or_insert_with(Instant::now);
                    if started.elapsed() < DRAIN_LIMIT {
                        std::thread::sleep(Duration::from_millis(5));
                        return Ok(());
                    }
                    self.settle_pending();
                }
                _ => self.settle_pending(),
            }
            self.fade_out = false;
        }
        Ok(())
    }
}

fn open(exclusive: bool, rate: u32) -> Result<(Stream, DeviceFormat), String> {
    let mut note = None;
    if exclusive {
        match open_bit_perfect(rate) {
            Ok(opened) => return Ok(opened),
            Err(reason) => {
                crate::android_media::bit_perfect_close();
                note = Some(format!(
                    "{}: {reason}. {}",
                    crate::i18n::tr("Bit-perfect недоступен", "Bit-perfect unavailable"),
                    crate::i18n::tr("Звук идёт через микшер Android.", "Sound goes through the Android mixer.")
                ));
            }
        }
    }
    let (stream, mut format) = open_shared()?;
    format.note = note;
    Ok((stream, format))
}

/// The track's rate, untouched, to the USB DAC (Android 14+).
fn open_bit_perfect(rate: u32) -> Result<(Stream, DeviceFormat), String> {
    let bp = crate::android_media::bit_perfect_open(rate)?;
    let (fmt, aaudio_format, bits, float) = match bp.encoding.as_str() {
        "i32" => (SampleFmt::I32, ndk_sys::AAUDIO_FORMAT_PCM_I32 as i32, 32, false),
        "i24" => (SampleFmt::I24P3, ndk_sys::AAUDIO_FORMAT_PCM_I24_PACKED as i32, 24, false),
        "i16" => (SampleFmt::I16, ndk_sys::AAUDIO_FORMAT_PCM_I16 as i32, 16, false),
        "f32" => (SampleFmt::F32, ndk_sys::AAUDIO_FORMAT_PCM_FLOAT as i32, 32, true),
        other => return Err(format!("{} {other}", crate::i18n::tr("неизвестный формат", "unknown format"))),
    };
    let stream = aaudio::Stream::open_direct(CHANNELS as i32, aaudio_format, bp.device_id, rate as i32)
        .map_err(|e| format!("AAudio: {}", e.text()))?;
    // Anything else would mean Android converts after all.
    if stream.sample_rate() as u32 != rate || stream.format() != aaudio_format || stream.channel_count() != CHANNELS as i32 {
        return Err(format!("{} {} Hz ≠ {rate} Hz", crate::i18n::tr("ЦАП открылся не на той частоте:", "the DAC opened at the wrong rate:"), stream.sample_rate()));
    }
    let burst = stream.frames_per_burst().max(64) as usize;
    let format = DeviceFormat {
        device_name: bp.name,
        rate,
        channels: CHANNELS as u16,
        bits,
        float,
        exclusive: true,
        note: None,
    };
    let stream = Stream { stream, rate, chunk: burst * 2, samples: Vec::new(), bytes: Vec::new(), fmt, bit_perfect: true };
    Ok((stream, format))
}

fn open_shared() -> Result<(Stream, DeviceFormat), String> {
    let stream = aaudio::Stream::open_output(CHANNELS as i32).map_err(|e| format!("AAudio: {}", e.text()))?;
    if !stream.is_float() || stream.channel_count() != CHANNELS as i32 {
        return Err(format!("AAudio opened {} channels, float: {}", stream.channel_count(), stream.is_float()));
    }
    let rate = stream.sample_rate() as u32;
    let burst = stream.frames_per_burst().max(64) as usize;
    let format = DeviceFormat {
        // The headphones or speaker Android routes media to (reported by MediaBridge.kt).
        device_name: crate::android_media::route_name(),
        rate,
        channels: CHANNELS as u16,
        bits: 32,
        float: true,
        exclusive: false,
        note: None,
    };
    let stream = Stream {
        stream,
        rate,
        chunk: burst * 2,
        samples: Vec::new(),
        bytes: Vec::new(),
        fmt: SampleFmt::F32,
        bit_perfect: false,
    };
    Ok((stream, format))
}
