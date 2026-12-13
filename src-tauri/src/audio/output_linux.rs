//! ALSA output backend for Linux.
//!
//! - Shared mode plays through ALSA's `default` device, which on a desktop is the sound server
//!   (PipeWire or PulseAudio), in 32-bit float at 48 kHz: the sound server's usual rate, so the
//!   engine's own resampler does any conversion, not the server's. The server mixes, so this is
//!   never bit-perfect (`exclusive: false`).
//! - Exclusive mode opens a DAC directly (`hw:CARD=…,DEV=…`), at the track's own rate and in the
//!   deepest integer format it takes. `hw` devices never convert: if the rate or format is refused,
//!   nothing is opened and shared mode is used with a note saying why. On a desktop the sound
//!   server (PipeWire, PulseAudio) holds the DAC; it is asked to let go through the D-Bus device
//!   reservation protocol (`reserve.rs`, as JACK does) and takes the DAC back when we close it.
//!
//! The thread mirrors `output_android.rs`: blocking writes from the ring, the same fades for pause
//! and flush, and the same `OutShared` reporting.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

use alsa::pcm::{Access, Format, HwParams, State, PCM};
use alsa::{Direction, ValueOr};
use crossbeam_channel::{Receiver, RecvTimeoutError, Sender, TryRecvError};
use rtrb::Consumer;

use super::backend::{OutCmd, OutShared, CHANNELS};
use super::reserve::{self, Reservation, ReserveError};
use super::convert::{convert, GainRamp, Rng, SampleFmt};
use super::{DeviceFormat, DeviceInfo};

/// Length of the fade used for pause, seek and volume changes.
const FADE_SECS: f64 = 0.012;
/// How long a pause may wait for the device to play out the fade already in its buffer.
const DRAIN_LIMIT: Duration = Duration::from_millis(600);
/// The rate asked of the sound server in shared mode.
const SHARED_RATE: u32 = 48_000;
/// Device buffer and period: generous, latency does not matter for music.
const BUFFER_US: u32 = 200_000;
const PERIOD_US: u32 = 50_000;

/// Integer formats a DAC may take bit-perfect, deepest first. (`S24_LE`, 24 bits in the low
/// bytes of 32, is left out: DACs that take it take `S32_LE` too.)
const DIRECT_FORMATS: [(Format, SampleFmt); 3] =
    [(Format::S32LE, SampleFmt::I32), (Format::S243LE, SampleFmt::I24P3), (Format::S16LE, SampleFmt::I16)];

/// The deepest of `DIRECT_FORMATS` that `accepts` says yes to.
fn pick_format(accepts: impl Fn(Format) -> bool) -> Option<(Format, SampleFmt)> {
    DIRECT_FORMATS.into_iter().find(|&(f, _)| accepts(f))
}

/// Why a DAC could not be opened bit-perfect.
#[derive(Debug)]
enum DirectError {
    /// Another program, usually the system's sound server, has the device.
    Busy,
    NoDevice,
    /// Exclusive mode was asked for the system default rather than a particular DAC.
    NotChosen,
    Refused(String),
}

impl DirectError {
    fn from_alsa(e: alsa::Error) -> DirectError {
        match e.errno() {
            libc::EBUSY => DirectError::Busy,
            libc::ENOENT | libc::ENODEV | libc::ENXIO => DirectError::NoDevice,
            _ => DirectError::Refused(e.to_string()),
        }
    }

    fn reason(&self) -> String {
        use crate::i18n::tr;
        match self {
            DirectError::Busy => tr("ЦАП занят другой программой", "another program is using the DAC").into(),
            DirectError::NoDevice => tr("устройство не найдено", "the device wasn't found").into(),
            DirectError::NotChosen => tr("выберите ЦАП в списке устройств", "choose the DAC in the device list").into(),
            DirectError::Refused(why) => why.clone(),
        }
    }
}

fn fallback_note(e: &DirectError) -> String {
    format!(
        "{}: {}. {}",
        crate::i18n::tr("Bit-perfect недоступен", "Bit-perfect unavailable"),
        e.reason(),
        crate::i18n::tr("Звук идёт через микшер Linux.", "Sound goes through the Linux mixer.")
    )
}

/// Exclusive mode tries `direct` on the chosen device first and falls back to `shared` with a note.
fn open_with<S>(
    exclusive: bool,
    device_id: Option<&str>,
    rate: u32,
    direct: impl FnOnce(&str, u32) -> Result<(S, DeviceFormat), DirectError>,
    shared: impl FnOnce() -> Result<(S, DeviceFormat), String>,
) -> Result<(S, DeviceFormat), String> {
    let mut note = None;
    if exclusive {
        let tried = match device_id.filter(|id| !id.is_empty()) {
            Some(id) => direct(id, rate),
            None => Err(DirectError::NotChosen),
        };
        match tried {
            Ok(opened) => return Ok(opened),
            Err(e) => note = Some(fallback_note(&e)),
        }
    }
    let (stream, mut format) = shared()?;
    format.note = note;
    Ok((stream, format))
}

fn open(exclusive: bool, device_id: Option<&str>, rate: u32) -> Result<(Stream, DeviceFormat), String> {
    open_with(exclusive, device_id, rate, open_direct, || open_shared("default"))
}

struct Stream {
    pcm: PCM,
    /// The sound server's permission to use the DAC; dropped after `pcm`, so the card is closed
    /// before the server takes it back.
    _reservation: Option<Reservation>,
    rate: u32,
    /// Frames handed to `writei` per call: one period.
    chunk: usize,
    samples: Vec<f64>,
    bytes: Vec<u8>,
    fmt: SampleFmt,
}

impl Stream {
    /// Frames written to the device but not yet played.
    fn in_device(&self) -> u64 {
        match self.pcm.state() {
            State::Running | State::Prepared | State::Draining | State::Paused => self.pcm.delay().map_or(0, |d| d.max(0) as u64),
            _ => 0,
        }
    }

    /// Ready for writing again after a stop or an underrun.
    fn reset(&self) {
        let _ = self.pcm.drop();
        let _ = self.pcm.prepare();
    }
}

/// Size the buffer, start playing once half of it is filled.
fn set_buffer(pcm: &PCM, hw: &HwParams) -> Result<usize, alsa::Error> {
    hw.set_buffer_time_near(BUFFER_US, ValueOr::Nearest)?;
    hw.set_period_time_near(PERIOD_US, ValueOr::Nearest)?;
    pcm.hw_params(hw)?;
    let (buffer, period) = {
        let hw = pcm.hw_params_current()?;
        (hw.get_buffer_size()?, hw.get_period_size()?)
    };
    let sw = pcm.sw_params_current()?;
    sw.set_start_threshold((buffer / 2).max(period))?;
    pcm.sw_params(&sw)?;
    Ok(period.max(64) as usize)
}

/// `hw:CARD=Chu2,DEV=0` → the card's index, as the reservation protocol names it.
fn card_index(device_id: &str) -> Option<i32> {
    let first = device_id.strip_prefix("hw:")?.split(',').next()?;
    let card = std::ffi::CString::new(first.strip_prefix("CARD=").unwrap_or(first)).ok()?;
    alsa::Card::from_str(&card).ok().map(|c| c.get_index())
}

/// Open `device_id`, giving a sound server that just let go of it a moment to close it.
fn open_pcm(device_id: &str, reserved: bool) -> Result<PCM, DirectError> {
    let deadline = Instant::now() + Duration::from_millis(if reserved { 2000 } else { 0 });
    loop {
        // Non-blocking: a blocking open of a busy `hw` device waits until the owner lets go,
        // instead of saying "busy". Writes wait with `snd_pcm_wait` first, so they stay
        // effectively blocking.
        match PCM::new(device_id, Direction::Playback, true) {
            Ok(pcm) => return Ok(pcm),
            Err(e) if e.errno() == libc::EBUSY && Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(DirectError::from_alsa(e)),
        }
    }
}

/// The DAC itself, at exactly `rate`, in its deepest integer format.
fn open_direct(device_id: &str, rate: u32) -> Result<(Stream, DeviceFormat), DirectError> {
    use crate::i18n::tr;
    let reservation = match card_index(device_id).map(|card| reserve::acquire(card, "SoSamb0 Music")) {
        Some(Ok(r)) => Some(r),
        Some(Err(ReserveError::Refused)) => return Err(DirectError::Busy),
        // No session bus, no sound server: just try the card.
        Some(Err(ReserveError::Unavailable(_))) | None => None,
    };
    let pcm = open_pcm(device_id, reservation.is_some())?;
    let (fmt, bits, chunk) = {
        let hw = HwParams::any(&pcm).map_err(DirectError::from_alsa)?;
        hw.set_access(Access::RWInterleaved).map_err(DirectError::from_alsa)?;
        hw.set_channels(CHANNELS as u32)
            .map_err(|_| DirectError::Refused(tr("ЦАП не принимает стерео", "the DAC doesn't take stereo").into()))?;
        let _ = hw.set_rate_resample(false);
        hw.set_rate(rate, ValueOr::Nearest)
            .map_err(|_| DirectError::Refused(format!("{} {rate} Hz", tr("ЦАП не поддерживает", "the DAC doesn't support"))))?;
        let (format, fmt) = pick_format(|f| hw.test_format(f).is_ok())
            .ok_or_else(|| DirectError::Refused(tr("ЦАП не принимает целочисленный звук", "the DAC takes no integer format").into()))?;
        hw.set_format(format).map_err(DirectError::from_alsa)?;
        let chunk = set_buffer(&pcm, &hw).map_err(DirectError::from_alsa)?;
        (fmt, fmt.bits(), chunk)
    };
    // `hw` never converts, but check anyway: anything else would not be bit-perfect.
    let actual = pcm.hw_params_current().and_then(|h| h.get_rate()).map_err(DirectError::from_alsa)?;
    if actual != rate {
        return Err(DirectError::Refused(format!("{} {actual} Hz ≠ {rate} Hz", tr("ЦАП открылся не на той частоте:", "the DAC opened at the wrong rate:"))));
    }
    let format = DeviceFormat {
        device_name: card_name(device_id).unwrap_or_else(|| device_id.to_string()),
        rate,
        channels: CHANNELS as u16,
        bits,
        float: false,
        exclusive: true,
        note: None,
    };
    Ok((Stream { pcm, _reservation: reservation, rate, chunk, samples: Vec::new(), bytes: Vec::new(), fmt }, format))
}

/// The system sound through `name` (`default`): float if it takes it, at the sound server's rate.
fn open_shared(name: &str) -> Result<(Stream, DeviceFormat), String> {
    let err = |e: alsa::Error| format!("ALSA {name}: {e}");
    let pcm = PCM::new(name, Direction::Playback, true).map_err(err)?;
    let (fmt, rate, chunk) = {
        let hw = HwParams::any(&pcm).map_err(err)?;
        hw.set_access(Access::RWInterleaved).map_err(err)?;
        hw.set_channels(CHANNELS as u32).map_err(err)?;
        let fmt = [(Format::FloatLE, SampleFmt::F32), (Format::S32LE, SampleFmt::I32), (Format::S16LE, SampleFmt::I16)]
            .into_iter()
            .find(|&(f, _)| hw.test_format(f).is_ok())
            .ok_or_else(|| format!("ALSA {name}: no usable sample format"))?;
        hw.set_format(fmt.0).map_err(err)?;
        let rate = hw.set_rate_near(SHARED_RATE, ValueOr::Nearest).map_err(err)?;
        let chunk = set_buffer(&pcm, &hw).map_err(err)?;
        (fmt.1, rate, chunk)
    };
    let format = DeviceFormat {
        device_name: crate::i18n::tr("Системный звук", "System sound").into(),
        rate,
        channels: CHANNELS as u16,
        bits: fmt.bits(),
        float: fmt.is_float(),
        exclusive: false,
        note: None,
    };
    Ok((Stream { pcm, _reservation: None, rate, chunk, samples: Vec::new(), bytes: Vec::new(), fmt }, format))
}

/// `hw:CARD=Chu2,DEV=0` → the card's own name ("Moondrop Chu2 DSP").
fn card_name(device_id: &str) -> Option<String> {
    let card = device_id.split(',').next()?;
    let ctl = alsa::Ctl::new(card, false).ok()?;
    let info = ctl.card_info().ok()?;
    info.get_name().ok().map(str::to_string)
}

/// Every playback device of every sound card, as `hw:` names for exclusive mode.
fn list_devices() -> Vec<DeviceInfo> {
    let mut out = Vec::new();
    for card in alsa::card::Iter::new().flatten() {
        let Ok(ctl) = alsa::Ctl::new(&format!("hw:{}", card.get_index()), false) else { continue };
        let Ok(info) = ctl.card_info() else { continue };
        let (Ok(id), Ok(name)) = (info.get_id(), info.get_name()) else { continue };
        let devices: Vec<(u32, String)> = alsa::ctl::PcmDeviceIter::new(&ctl)
            .flatten()
            .filter_map(|dev| {
                let pcm = ctl.pcm_info(dev, 0, Direction::Playback).ok()?;
                Some((dev, pcm.get_name().unwrap_or_default().to_string()))
            })
            .collect();
        let several = devices.len() > 1;
        for (dev, pcm_name) in devices {
            out.push(DeviceInfo {
                id: format!("hw:CARD={id},DEV={dev}"),
                name: if several && !pcm_name.is_empty() { format!("{name} — {pcm_name}") } else { name.to_string() },
                is_default: false,
            });
        }
    }
    out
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
            if self.running
                && let Err(e) = self.render()
            {
                eprintln!("lumen: output device failed: {e}");
                self.stop_stream();
                self.stream = None;
                self.settle_pending();
                self.shared.failed.store(true, Ordering::Release);
            }
        }
    }

    fn handle(&mut self, cmd: OutCmd) {
        match cmd {
            OutCmd::Open { device_id, exclusive, rate, reply } => {
                self.settle_pending();
                self.stop_stream();
                // Release the old device first: it may be the one being opened again.
                self.stream = None;
                let answer = open(exclusive, device_id.as_deref(), rate).map(|(stream, format)| {
                    self.gain.step = 1.0 / (FADE_SECS * stream.rate as f64);
                    self.stream = Some(stream);
                    self.gain.current = self.shared.volume();
                    format
                });
                let _ = reply.send(answer);
            }
            OutCmd::Start => {
                // Resumed before a pause had finished fading: keep playing, the pause is over.
                if let Some(Pending::Pause { reply, .. }) = self.pending.take_if(|p| matches!(p, Pending::Pause { .. })) {
                    let _ = reply.send(());
                }
                if let (Some(s), false) = (&self.stream, self.running) {
                    if matches!(s.pcm.state(), State::Setup | State::XRun | State::Suspended) {
                        s.reset();
                    }
                    self.running = true;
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
                let _ = reply.send(list_devices());
            }
        }
    }

    /// Stop playing. Only the faded-out tail is left in the device at this point, so dropping it
    /// loses nothing.
    fn stop_stream(&mut self) {
        if let (Some(s), true) = (&self.stream, self.running) {
            s.reset();
        }
        self.running = false;
    }

    /// Drop everything queued in the ring and restart the play counter.
    fn discard(&mut self, fade_in: bool) {
        let n = self.consumer.slots();
        if let Ok(chunk) = self.consumer.read_chunk(n) {
            chunk.commit_all();
        }
        if let (Some(s), false) = (&self.stream, self.running) {
            s.reset();
        }
        self.written = 0;
        self.shared.frames_played.store(0, Ordering::Release);
        self.shared.tap.lock().clear();
        self.fade_out = false;
        self.gain.current = if fade_in { 0.0 } else { self.shared.volume() };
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

    /// Report how much of the real audio the device has actually played, not just been given.
    fn update_played(&self) {
        if let Some(s) = &self.stream {
            let played = self.written.saturating_sub(s.in_device());
            self.shared.frames_played.fetch_max(played, Ordering::AcqRel);
        }
    }

    /// Move one chunk from the ring to the device, blocking until it fits.
    fn render(&mut self) -> Result<(), alsa::Error> {
        let level = self.shared.volume();
        let Some(s) = &mut self.stream else {
            self.running = false;
            return Ok(());
        };
        let queued = self.consumer.slots() / CHANNELS;
        // While fading out, take only what the fade needs: whatever is left in the ring is the
        // music to resume with (a pause) or is thrown away anyway (a flush).
        let limit = if self.fade_out { (self.gain.current / self.gain.step).ceil() as usize } else { s.chunk };
        let frames = queued.min(s.chunk).min(limit);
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
                // Guard against a stuck device; normally there is room within a period.
                match s.pcm.wait(Some(1000)) {
                    Ok(true) => {}
                    Ok(false) => return Err(alsa::Error::new("snd_pcm_wait", libc::ETIMEDOUT)),
                    Err(e) => {
                        s.pcm.try_recover(e, true)?;
                        continue;
                    }
                }
                match s.pcm.io_bytes().writei(&s.bytes[done * frame_bytes..frames * frame_bytes]) {
                    Ok(n) => done += n,
                    Err(e) if e.errno() == libc::EAGAIN => {}
                    // Underrun (the ring ran dry, e.g. while a stream buffers) or a suspend:
                    // get ready again and go on; anything else, like an unplugged DAC, is fatal.
                    Err(e) => s.pcm.try_recover(e, true)?,
                }
            }
            self.written += frames as u64;
        } else {
            if self.fade_out {
                // Nothing is playing, so there is nothing to fade.
                self.gain.current = 0.0;
            }
            // The device starts by itself once half its buffer is filled; a shorter tail (the end
            // of the queue after a stall) has to be started by hand or it would never play.
            if s.pcm.state() == State::Prepared && s.in_device() > 0 {
                let _ = s.pcm.start();
            }
            // Ring is empty: let the device play what it has instead of spinning.
            std::thread::sleep(Duration::from_millis(5));
        }
        self.update_played();

        if self.fade_out && self.gain.current <= 0.0 {
            let drained = self.stream.as_ref().is_none_or(|s| s.in_device() == 0);
            match &mut self.pending {
                // Let the fade itself be heard before the stream stops, or the pause would cut
                // the music mid-buffer.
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

#[cfg(test)]
mod tests {
    use super::*;

    fn shared_format() -> DeviceFormat {
        DeviceFormat {
            device_name: "System sound".into(),
            rate: SHARED_RATE,
            channels: 2,
            bits: 32,
            float: true,
            exclusive: false,
            note: None,
        }
    }

    #[test]
    fn pick_format_prefers_deepest_integer() {
        let pick = |accepted: &[Format]| pick_format(|f| accepted.contains(&f)).map(|(f, _)| f);
        assert_eq!(pick(&[Format::S16LE, Format::S243LE, Format::S32LE]), Some(Format::S32LE));
        assert_eq!(pick(&[Format::S16LE, Format::S243LE]), Some(Format::S243LE));
        assert_eq!(pick(&[Format::S16LE]), Some(Format::S16LE));
        assert_eq!(pick(&[]), None);
        assert_eq!(pick(&[Format::FloatLE]), None);
    }

    #[test]
    fn exclusive_busy_falls_back_with_a_note() {
        let (_, format) = open_with(true, Some("hw:CARD=Dac,DEV=0"), 44_100, |_, _| Err::<((), DeviceFormat), _>(DirectError::Busy), || Ok(((), shared_format()))).unwrap();
        assert!(!format.exclusive);
        let note = format.note.expect("a note saying why");
        assert!(note.contains("занят") || note.contains("another program"), "{note}");
    }

    #[test]
    fn exclusive_without_a_chosen_dac_says_so() {
        let mut tried = false;
        let (_, format) = open_with(true, None, 44_100, |_, _| { tried = true; Err::<((), DeviceFormat), _>(DirectError::NoDevice) }, || Ok(((), shared_format()))).unwrap();
        assert!(!tried);
        let note = format.note.unwrap();
        assert!(note.contains("выберите ЦАП") || note.contains("choose the DAC"), "{note}");
    }

    #[test]
    fn shared_mode_never_tries_the_dac() {
        let (_, format) = open_with(false, Some("hw:CARD=Dac,DEV=0"), 44_100, |_, _| -> Result<((), DeviceFormat), DirectError> { panic!("opened the DAC") }, || Ok(((), shared_format()))).unwrap();
        assert_eq!(format.note, None);
    }

    #[test]
    fn open_missing_device_is_an_error() {
        assert!(open_direct("hw:CARD=NoSuchCard,DEV=0", 44_100).is_err());
        assert!(open_shared("lumen_no_such_pcm").is_err());
        // Exclusive on a missing DAC still plays through the system sound when there is one.
        if let Ok((_, format)) = open(true, Some("hw:CARD=NoSuchCard,DEV=0"), 44_100) {
            assert!(!format.exclusive && format.note.is_some());
        }
    }

    /// A pause fades out and stops, but leaves the rest of the queued music in the ring for the
    /// resume. Needs a sound device: `cargo test --lib -- --ignored pause_keeps`.
    #[test]
    #[ignore]
    fn pause_keeps_the_rest_of_the_music() {
        let rate = 48_000usize;
        let total = rate;
        let (mut producer, consumer) = rtrb::RingBuffer::<f64>::new(2 * rate * CHANNELS);
        let shared = Arc::new(OutShared::new());
        let tx = spawn(consumer, shared.clone());
        let (reply, answer) = crossbeam_channel::bounded(1);
        tx.send(OutCmd::Open { device_id: None, exclusive: false, rate: rate as u32, reply }).unwrap();
        answer.recv().unwrap().unwrap();
        // A second of tone, then play for 0.2 s and pause.
        for i in 0..total {
            let v = 0.05 * (2.0 * std::f64::consts::PI * 440.0 * i as f64 / rate as f64).sin();
            producer.push(v).unwrap();
            producer.push(v).unwrap();
        }
        tx.send(OutCmd::Start).unwrap();
        std::thread::sleep(Duration::from_millis(200));
        let (reply, paused) = crossbeam_channel::bounded(1);
        let asked = Instant::now();
        tx.send(OutCmd::Pause(reply)).unwrap();
        paused.recv_timeout(Duration::from_millis(500)).expect("pause answered within the engine's wait");
        println!("pause took {:?}", asked.elapsed());
        let left = (2 * rate * CHANNELS - producer.slots()) / CHANNELS;
        let played = shared.frames_played.load(Ordering::Acquire) as usize;
        println!("left in the ring: {left} frames, played {played}");
        // What went out: 0.2 s, the device buffer (played out before the fade) and the 12 ms fade.
        // Everything else waits for the resume.
        assert!(left > total / 2, "the pause swallowed the music: {left} left");
        assert_eq!(played + left, total, "every frame is either played or still queued");
    }

    /// Plays a quiet 440 Hz tone for a second on `default`: `cargo test --lib -- --ignored plays_a_second`.
    #[test]
    #[ignore]
    fn plays_a_second_of_tone_on_default() {
        let (stream, format) = open_shared("default").expect("open default");
        println!("opened: {} Hz, {} bits, float {}", format.rate, format.bits, format.float);
        let (mut producer, consumer) = rtrb::RingBuffer::<f64>::new(format.rate as usize * CHANNELS);
        drop(stream);
        let shared = Arc::new(OutShared::new());
        let tx = spawn(consumer, shared.clone());
        let (reply, answer) = crossbeam_channel::bounded(1);
        tx.send(OutCmd::Open { device_id: None, exclusive: false, rate: format.rate, reply }).unwrap();
        answer.recv().unwrap().unwrap();
        let rate = format.rate as f64;
        let frames = format.rate as usize;
        for i in 0..frames {
            let v = 0.1 * (2.0 * std::f64::consts::PI * 440.0 * i as f64 / rate).sin();
            while producer.slots() < CHANNELS {
                std::thread::sleep(Duration::from_millis(1));
            }
            producer.push(v).unwrap();
            producer.push(v).unwrap();
            if i == 4096 {
                tx.send(OutCmd::Start).unwrap();
            }
        }
        // The ring holds the whole second, so wait for the device to play it.
        let start = Instant::now();
        while shared.frames_played.load(Ordering::Acquire) < frames as u64 * 9 / 10 && start.elapsed() < Duration::from_secs(3) {
            std::thread::sleep(Duration::from_millis(20));
        }
        println!("took {:?}", start.elapsed());
        let played = shared.frames_played.load(Ordering::Acquire);
        println!("frames played: {played} of {frames}");
        assert!(!shared.failed.load(Ordering::Acquire));
        assert!(played as f64 > frames as f64 * 0.8, "played {played}");
    }
}
