use std::path::{Path, PathBuf};

use crate::audio::deck::Deck;
use crate::audio::TrackReq;

/// `LUMEN_TESTDATA` points elsewhere when the tests run on another machine (a phone).
fn testdata(name: &str) -> PathBuf {
    std::env::var_os("LUMEN_TESTDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| Path::new(env!("CARGO_MANIFEST_DIR")).join("src/audio/formats/testdata"))
        .join(name)
}

fn open(path: &Path) -> Deck {
    let suffix = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_string();
    let req = TrackReq {
        token: 1,
        url: path.to_string_lossy().into_owned(),
        cache_key: String::new(),
        suffix,
        duration: 0.0,
        album_id: String::new(),
        replay_gain: Default::default(),
        live: false,
    };
    Deck::open(req, &std::env::temp_dir(), 0).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
}

/// Decode the whole file; returns the left channel.
fn decode_left(deck: &mut Deck) -> Vec<f64> {
    deck.fill(usize::MAX);
    assert!(deck.eof && deck.error.is_none(), "{:?}", deck.error);
    deck.fifo.iter().step_by(2).copied().collect()
}

/// Least-squares fit of a sine at `freq` over `x`: returns (amplitude, residual RMS).
fn fit_sine(x: &[f64], rate: f64, freq: f64) -> (f64, f64) {
    let w = 2.0 * std::f64::consts::PI * freq / rate;
    let (mut ss, mut sc, mut cc, mut xs, mut xc) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for (n, &v) in x.iter().enumerate() {
        let (s, c) = (w * n as f64).sin_cos();
        ss += s * s;
        sc += s * c;
        cc += c * c;
        xs += v * s;
        xc += v * c;
    }
    let det = ss * cc - sc * sc;
    let a = (xs * cc - xc * sc) / det;
    let b = (xc * ss - xs * sc) / det;
    let resid = x
        .iter()
        .enumerate()
        .map(|(n, &v)| {
            let (s, c) = (w * n as f64).sin_cos();
            (v - a * s - b * c).powi(2)
        })
        .sum::<f64>()
        / x.len() as f64;
    ((a * a + b * b).sqrt(), resid.sqrt())
}

/// The middle of a signal, away from fades and filter edges.
fn middle(x: &[f64]) -> &[f64] {
    &x[x.len() / 4..x.len() * 3 / 4]
}

#[test]
fn opus_in_ogg_decodes_to_the_right_tone() {
    let mut deck = open(&testdata("sine1k.opus"));
    assert_eq!(deck.info.codec, "opus");
    assert_eq!(deck.info.rate, 48_000);
    assert!(!deck.info.lossless && deck.info.bits.is_none());
    let left = decode_left(&mut deck);
    // 3 seconds, give or take the encoder's padding.
    assert!((left.len() as f64 / 48_000.0 - 3.0).abs() < 0.03, "{} frames", left.len());
    let (amp, resid) = fit_sine(middle(&left), 48_000.0, 1000.0);
    // ffmpeg's sine is at 1/8 full scale, halved, then spread to stereo at -3 dB.
    let expected = 0.125 * 0.5 * std::f64::consts::FRAC_1_SQRT_2;
    assert!((amp - expected).abs() < 0.001, "amplitude {amp}");
    assert!(resid < 0.001, "residual {resid}");
}

/// Sample by sample against libopus (through ffmpeg). Needs ffmpeg on the PATH:
/// `cargo test --lib -- --ignored opus_matches_libopus`
#[test]
#[ignore]
fn opus_matches_libopus() {
    for name in ["sine1k.opus", "sine440-mono.webm", "surround.opus"] {
        let path = testdata(name);
        let mut deck = open(&path);
        deck.fill(usize::MAX);
        let mono = deck.info.channels == 1;
        let mut cmd = std::process::Command::new("ffmpeg");
        cmd.args(["-v", "error", "-c:a", "libopus", "-i"]).arg(&path);
        // ffmpeg spreads mono to stereo at -3 dB where we copy it: compare mono as mono.
        if !mono {
            cmd.args(["-ac", "2"]);
        }
        let out = cmd.args(["-f", "f64le", "-"]).output().expect("ffmpeg");
        let reference: Vec<f64> =
            out.stdout.as_chunks::<8>().0.iter().map(|b| f64::from_le_bytes(*b)).collect();
        let ours: Vec<f64> = if mono { deck.fifo.iter().step_by(2).copied().collect() } else { deck.fifo.clone() };
        let per_frame = if mono { 1 } else { 2 };
        // WebM's end padding is kept (Symphonia's Matroska reader doesn't mark it): allow a packet.
        assert!((ours.len() as i64 - reference.len() as i64).abs() <= per_frame * 960, "{name}: {} vs {}", ours.len(), reference.len());
        // Downmixes differ between ffmpeg and us for surround: the length is all we compare there.
        if name == "surround.opus" {
            continue;
        }
        let n = ours.len().min(reference.len());
        let worst = ours[..n].iter().zip(&reference[..n]).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max);
        println!("{name}: {n} samples, largest difference {worst:e}");
        assert!(worst < 1e-3, "{name}: differs from libopus by {worst}");
    }
}

#[test]
fn opus_in_webm_mono_decodes() {
    let mut deck = open(&testdata("sine440-mono.webm"));
    assert_eq!(deck.info.channels, 1);
    let left = decode_left(&mut deck);
    assert!((left.len() as f64 / 48_000.0 - 2.0).abs() < 0.03, "{} frames", left.len());
    let (amp, resid) = fit_sine(middle(&left), 48_000.0, 440.0);
    // ffmpeg's sine source is at 1/8 full scale.
    assert!((amp - 0.125).abs() < 0.005, "amplitude {amp}");
    assert!(resid < 0.003, "residual {resid}");
}

#[test]
fn opus_surround_decodes() {
    let mut deck = open(&testdata("surround.opus"));
    assert_eq!(deck.info.channels, 6);
    let left = decode_left(&mut deck);
    let (amp, _) = fit_sine(middle(&left), 48_000.0, 1000.0);
    assert!(amp > 0.05, "surround downmix lost the tone ({amp})");
}

#[test]
fn opus_seek_lands_where_asked() {
    let mut deck = open(&testdata("sine1k.opus"));
    let reached = deck.seek(1.5).unwrap();
    assert!((reached - 1.5).abs() < 1e-6, "{reached}");
    let left = decode_left(&mut deck);
    assert!((left.len() as f64 / 48_000.0 - 1.5).abs() < 0.03, "{} frames after the seek", left.len());
}

// ---------------------------------------------------------------- DSD

/// A stereo DSF file holding a sine, made with a second-order sigma-delta modulator.
fn write_dsf(path: &Path, dsd_rate: u32, secs: f64, freq: f64, amp: f64) {
    let samples = (f64::from(dsd_rate) * secs) as u64;
    let block = 4096usize;
    let bytes_per_ch = samples.div_ceil(8) as usize;
    let groups = bytes_per_ch.div_ceil(block);
    let mut chans = vec![vec![0u8; groups * block]; 2];
    for (c, data) in chans.iter_mut().enumerate() {
        let (mut i1, mut i2, mut y) = (0.0f64, 0.0f64, 0.0f64);
        for n in 0..samples as usize {
            let x = amp * (2.0 * std::f64::consts::PI * freq * n as f64 / f64::from(dsd_rate) + c as f64).sin();
            i1 += x - y;
            i2 += i1 - y;
            y = if i2 >= 0.0 { 1.0 } else { -1.0 };
            if y > 0.0 {
                data[n / 8] |= 1 << (n % 8); // DSF: least significant bit first
            }
        }
    }
    let mut data = Vec::with_capacity(groups * block * 2);
    for g in 0..groups {
        for ch in &chans {
            data.extend_from_slice(&ch[g * block..(g + 1) * block]);
        }
    }
    let mut f = Vec::new();
    f.extend_from_slice(b"DSD ");
    f.extend_from_slice(&28u64.to_le_bytes());
    f.extend_from_slice(&(28 + 52 + 12 + data.len() as u64).to_le_bytes());
    f.extend_from_slice(&0u64.to_le_bytes());
    f.extend_from_slice(b"fmt ");
    f.extend_from_slice(&52u64.to_le_bytes());
    for v in [1u32, 0, 2, 2, dsd_rate, 1] {
        f.extend_from_slice(&v.to_le_bytes());
    }
    f.extend_from_slice(&samples.to_le_bytes());
    f.extend_from_slice(&(block as u32).to_le_bytes());
    f.extend_from_slice(&0u32.to_le_bytes());
    f.extend_from_slice(b"data");
    f.extend_from_slice(&(12 + data.len() as u64).to_le_bytes());
    f.extend_from_slice(&data);
    std::fs::write(path, f).unwrap();
}

#[test]
fn dsd64_converts_to_clean_pcm() {
    let path = std::env::temp_dir().join("lumen-test-dsd64.dsf");
    write_dsf(&path, 2_822_400, 1.0, 1000.0, 0.5);
    let mut deck = open(&path);
    assert_eq!(deck.info.codec, "DSD64");
    assert_eq!(deck.info.rate, 176_400);
    assert!(deck.info.lossless && deck.info.bits.is_none(), "converted DSD is never bit-perfect");
    let left = decode_left(&mut deck);
    assert_eq!(left.len(), 176_400);
    let (amp, resid) = fit_sine(middle(&left), 176_400.0, 1000.0);
    assert!((amp - 0.5).abs() < 0.005, "amplitude {amp}");
    // Everything but the tone (filter leakage and the modulator's own noise) stays below -60 dB.
    assert!(resid < 0.5e-3, "residual {resid}");
    let _ = std::fs::remove_file(&path);
}

#[test]
fn dsd128_converts_too() {
    let path = std::env::temp_dir().join("lumen-test-dsd128.dsf");
    write_dsf(&path, 5_644_800, 0.5, 3000.0, 0.4);
    let mut deck = open(&path);
    assert_eq!((deck.info.codec.as_str(), deck.info.rate), ("DSD128", 176_400));
    let left = decode_left(&mut deck);
    assert_eq!(left.len(), 88_200);
    let (amp, resid) = fit_sine(middle(&left), 176_400.0, 3000.0);
    assert!((amp - 0.4).abs() < 0.005 && resid < 0.5e-3, "amplitude {amp}, residual {resid}");
    let _ = std::fs::remove_file(&path);
}

#[test]
fn dsd_seek_matches_continuous_playback() {
    let path = std::env::temp_dir().join("lumen-test-dsd-seek.dsf");
    write_dsf(&path, 2_822_400, 1.0, 1000.0, 0.5);
    let whole = decode_left(&mut open(&path));
    let mut deck = open(&path);
    let reached = deck.seek(0.6).unwrap();
    assert!((reached - 0.6).abs() < 1e-9, "{reached}");
    let tail = decode_left(&mut deck);
    let from = (0.6 * 176_400.0f64).round() as usize;
    assert_eq!(tail.len(), whole.len() - from);
    assert!(tail.iter().zip(&whole[from..]).all(|(a, b)| (a - b).abs() < 1e-12), "seeked audio differs");
    let _ = std::fs::remove_file(&path);
}

// ---------------------------------------------------------------- APE

fn fnv1a(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |h, &b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3))
}

/// Every APE layout decodes to exactly the reference decoder's output: our samples, written back as
/// the file's PCM, hash the same as the reference WAV's data.
#[test]
fn ape_is_bit_exact() {
    // (file, bytes of PCM, FNV-1a of the reference WAV's data chunk)
    let cases = [
        ("multiframe_16s_c2000", 529_200, 0x4042_e701_60d5_adb5u64),
        ("short_16s_c2000", 1_024, 0xe60f_5048_800f_d17a),
        ("sine_16m_c2000", 88_200, 0x8303_6b5a_55b9_2605),
        ("sine_16s_c2000", 176_400, 0x44c3_3c33_69c5_eb95),
        ("sine_24s_c2000", 264_600, 0x7536_c33e_edbc_89e5),
        ("sine_32s_c2000", 352_800, 0x0d5c_7144_1a64_6e85),
        ("sine_8s_c2000", 88_200, 0x05fd_2137_27cf_b805),
    ];
    for (name, len, hash) in cases {
        let mut deck = open(&testdata(&format!("ape/{name}.ape")));
        assert_eq!(deck.info.codec, "APE");
        assert!(deck.info.lossless);
        let bits = deck.info.bits.expect("APE keeps its bit depth");
        let mono = deck.info.channels == 1;
        deck.fill(usize::MAX);
        assert!(deck.eof && deck.error.is_none(), "{name}: {:?}", deck.error);
        let samples: Vec<f64> = if mono { deck.fifo.iter().step_by(2).copied().collect() } else { deck.fifo.clone() };
        let mut pcm = Vec::new();
        for s in samples {
            match bits {
                8 => pcm.push(((s * 128.0).round() as i32 + 128) as u8),
                16 => pcm.extend_from_slice(&((s * 32_768.0).round() as i16).to_le_bytes()),
                24 => pcm.extend_from_slice(&((s * 8_388_608.0).round() as i32).to_le_bytes()[..3]),
                _ => pcm.extend_from_slice(&((s * 2_147_483_648.0).round() as i32).to_le_bytes()),
            }
        }
        assert_eq!(pcm.len(), len, "{name}: length");
        assert_eq!(fnv1a(&pcm), hash, "{name}: samples differ from the reference");
    }
}

#[test]
fn ape_seek_lands_on_the_exact_sample() {
    let path = testdata("ape/multiframe_16s_c2000.ape");
    let mut whole = open(&path);
    whole.fill(usize::MAX);
    let mut deck = open(&path);
    let reached = deck.seek(1.25).unwrap();
    assert!((reached - 1.25).abs() < 1e-9, "{reached}");
    deck.fill(usize::MAX);
    let from = (1.25 * 44_100.0f64).round() as usize * 2;
    assert_eq!(deck.fifo.len(), whole.fifo.len() - from);
    assert!(deck.fifo == whole.fifo[from..], "seeked audio differs");
}

// ---------------------------------------------------------------- streaming

/// Play a file the way the phone does: from the server, while it is still downloading.
fn stream(body: Vec<u8>, suffix: &str) -> Deck {
    let (url, _) = crate::audio::source::tests::serve(body);
    let req = TrackReq {
        token: 1,
        url,
        cache_key: String::new(),
        suffix: suffix.into(),
        duration: 0.0,
        album_id: String::new(),
        replay_gain: Default::default(),
        live: false,
    };
    let mut deck = Deck::open(req, &std::env::temp_dir(), 0).unwrap();
    let started = std::time::Instant::now();
    while !deck.eof {
        assert!(started.elapsed().as_secs() < 30, "stalled");
        if !deck.fill(1 << 20) {
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
    }
    assert!(deck.error.is_none(), "{:?}", deck.error);
    deck
}

#[test]
fn ape_and_dsd_play_while_downloading() {
    let ape = testdata("ape/multiframe_16s_c2000.ape");
    let streamed = stream(std::fs::read(&ape).unwrap(), "ape");
    let mut local = open(&ape);
    local.fill(usize::MAX);
    assert!(streamed.fifo == local.fifo, "streamed APE differs from the file");

    let dsf = std::env::temp_dir().join("lumen-test-dsd-stream.dsf");
    write_dsf(&dsf, 2_822_400, 1.0, 1000.0, 0.5);
    let streamed = stream(std::fs::read(&dsf).unwrap(), "dsf");
    let mut local = open(&dsf);
    local.fill(usize::MAX);
    assert!(streamed.fifo == local.fifo, "streamed DSD differs from the file");
    let _ = std::fs::remove_file(&dsf);
}

/// How much faster than real time the decoders run (DSD's filter is the heavy one):
/// `cargo test --release --lib -- --ignored --nocapture decode_speed`
#[test]
#[ignore]
fn decode_speed() {
    let mut files = vec![(testdata("ape/multiframe_16s_c2000.ape"), None), (testdata("sine1k.opus"), None)];
    for (rate, name) in [(2_822_400, "DSD64"), (5_644_800, "DSD128"), (11_289_600, "DSD256")] {
        let path = std::env::temp_dir().join(format!("lumen-speed-{name}.dsf"));
        write_dsf(&path, rate, 3.0, 1000.0, 0.5);
        files.push((path.clone(), Some(path)));
    }
    for (path, temp) in files {
        let started = std::time::Instant::now();
        let mut deck = open(&path);
        deck.fill(usize::MAX);
        let audio = deck.fifo.len() as f64 / 2.0 / f64::from(deck.info.rate);
        let took = started.elapsed().as_secs_f64();
        println!("{:>7}: {:>6.0}x real time", deck.info.codec, audio / took);
        if let Some(p) = temp {
            let _ = std::fs::remove_file(p);
        }
    }
}
