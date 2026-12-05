//! Loudness measured by the player itself (EBU R128 / ReplayGain 2.0), for tracks without
//! ReplayGain tags. A track is measured once, in the background, as soon as its whole file is on
//! disk (stream cache or offline downloads); the result is kept in a small file per track and used
//! by the ReplayGain stage from the next time the track plays.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

use crossbeam_channel::{unbounded, Sender};
use ebur128::{EbuR128, Mode};

use super::deck::Deck;
use super::TrackReq;

/// ReplayGain 2.0 reference level.
pub const TARGET_LUFS: f64 = -18.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Measured {
    /// Integrated loudness, LUFS.
    pub lufs: f64,
    /// Highest sample, linear (1.0 = full scale).
    pub peak: f64,
}

impl Measured {
    pub fn gain_db(&self) -> f64 {
        TARGET_LUFS - self.lufs
    }
}

struct Store {
    dir: PathBuf,
    known: Mutex<HashMap<String, Option<Measured>>>,
    jobs: Sender<(String, PathBuf, String)>,
}

static STORE: OnceLock<Store> = OnceLock::new();
/// Measuring is only worth the CPU while normalisation is in use.
static ENABLED: AtomicBool = AtomicBool::new(false);

fn sanitize(key: &str) -> String {
    key.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect()
}

/// Start the background measurer. Results are kept in `dir`.
pub fn init(dir: PathBuf) {
    let _ = fs::create_dir_all(&dir);
    let (tx, rx) = unbounded::<(String, PathBuf, String)>();
    if STORE.set(Store { dir, known: Mutex::new(HashMap::new()), jobs: tx }).is_err() {
        return;
    }
    let _ = std::thread::Builder::new().name("loudness".into()).spawn(move || {
        for (key, path, suffix) in rx {
            if get(&key).is_some() {
                continue;
            }
            match measure(&path, &suffix) {
                Ok(m) => save(&key, m),
                Err(e) => eprintln!("loudness: {key}: {e}"),
            }
        }
    });
}

pub fn set_enabled(on: bool) {
    ENABLED.store(on, Ordering::Relaxed);
}

/// The stored measurement for a track, if it was measured.
pub fn get(key: &str) -> Option<Measured> {
    let store = STORE.get()?;
    if key.is_empty() {
        return None;
    }
    if let Some(v) = store.known.lock().unwrap().get(key) {
        return *v;
    }
    let text = fs::read_to_string(store.dir.join(format!("{}.r128", sanitize(key)))).ok();
    let value = text.and_then(|t| {
        let mut it = t.split_whitespace().map(|x| x.parse::<f64>().ok());
        Some(Measured { lufs: it.next()??, peak: it.next()?? })
    });
    store.known.lock().unwrap().insert(key.to_string(), value);
    value
}

fn save(key: &str, m: Measured) {
    let Some(store) = STORE.get() else { return };
    let _ = fs::write(store.dir.join(format!("{}.r128", sanitize(key))), format!("{:.2} {:.6}\n", m.lufs, m.peak));
    store.known.lock().unwrap().insert(key.to_string(), Some(m));
}

/// A complete copy of the track is at `path`: measure it in the background unless already done.
pub fn request(key: &str, path: &Path, suffix: &str) {
    if !ENABLED.load(Ordering::Relaxed) || key.is_empty() || get(key).is_some() {
        return;
    }
    if let Some(store) = STORE.get() {
        let _ = store.jobs.send((key.to_string(), path.to_path_buf(), suffix.to_string()));
    }
}

/// Decode the whole file and measure it.
pub fn measure(path: &Path, suffix: &str) -> Result<Measured, String> {
    let req = TrackReq {
        token: 0,
        url: path.to_string_lossy().into_owned(),
        cache_key: String::new(),
        suffix: suffix.to_string(),
        duration: 0.0,
        album_id: String::new(),
        replay_gain: Default::default(),
        live: false,
    };
    let mut deck = Deck::open(req, Path::new(""), 0)?;
    let rate = deck.info.rate;
    let mut meter = EbuR128::new(2, rate, Mode::I | Mode::SAMPLE_PEAK).map_err(|e| format!("{e:?}"))?;
    loop {
        deck.fill(16_384);
        if !deck.fifo.is_empty() {
            meter.add_frames_f64(&deck.fifo).map_err(|e| format!("{e:?}"))?;
            deck.fifo.clear();
        }
        if deck.eof {
            break;
        }
    }
    if let Some(e) = deck.error.take() {
        return Err(e);
    }
    let lufs = meter.loudness_global().map_err(|e| format!("{e:?}"))?;
    if !lufs.is_finite() {
        return Err("silent track".into());
    }
    let peak = meter.sample_peak(0).unwrap_or(1.0).max(meter.sample_peak(1).unwrap_or(1.0));
    Ok(Measured { lufs, peak })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A WAV file with a sine of the given amplitude.
    fn sine_wav(path: &Path, amplitude: f64, secs: u32) {
        let rate = 48_000u32;
        let mut data = Vec::new();
        for i in 0..rate * secs {
            let v = (amplitude * (2.0 * std::f64::consts::PI * 1000.0 * i as f64 / rate as f64).sin() * 32767.0) as i16;
            for _ in 0..2 {
                data.extend_from_slice(&v.to_le_bytes());
            }
        }
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&rate.to_le_bytes());
        wav.extend_from_slice(&(rate * 4).to_le_bytes());
        wav.extend_from_slice(&4u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&(data.len() as u32).to_le_bytes());
        wav.extend_from_slice(&data);
        fs::write(path, wav).unwrap();
    }

    #[test]
    fn louder_tracks_get_less_gain() {
        let dir = std::env::temp_dir();
        let quiet = dir.join(format!("lumen-r128-quiet-{}.wav", std::process::id()));
        let loud = dir.join(format!("lumen-r128-loud-{}.wav", std::process::id()));
        sine_wav(&quiet, 0.1, 4);
        sine_wav(&loud, 0.8, 4);
        let q = measure(&quiet, "wav").unwrap();
        let l = measure(&loud, "wav").unwrap();
        let _ = fs::remove_file(&quiet);
        let _ = fs::remove_file(&loud);
        // 8x the amplitude is 18 dB louder, and needs 18 dB less gain.
        assert!((q.lufs - l.lufs + 18.06).abs() < 0.3, "{q:?} {l:?}");
        assert!((q.gain_db() - l.gain_db() - 18.06).abs() < 0.3);
        assert!((l.peak - 0.8).abs() < 0.01, "{l:?}");
    }
}
