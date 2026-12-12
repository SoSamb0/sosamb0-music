//! Formats Symphonia doesn't cover. Opus plugs into Symphonia as a codec (its Ogg and Matroska
//! readers already exist); Monkey's Audio and DSD have their own readers (`Native`), which the deck
//! uses instead of Symphonia.

use std::io::{Read, Seek, SeekFrom};
use std::sync::OnceLock;

use symphonia::core::codecs::registry::CodecRegistry;
use symphonia::core::io::MediaSource;

mod ape;
mod dsf;
mod opus;

/// Symphonia's codecs plus Opus.
pub fn codecs() -> &'static CodecRegistry {
    static REGISTRY: OnceLock<CodecRegistry> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        let mut r = CodecRegistry::new();
        symphonia::default::register_enabled_codecs(&mut r);
        r.register_audio_decoder::<opus::OpusDecoder>();
        r
    })
}

/// What a native reader plays.
#[derive(Clone, Debug)]
pub struct NativeInfo {
    /// Shown to the listener ("APE", "DSD64").
    pub codec: String,
    pub rate: u32,
    pub channels: u16,
    /// Bits per sample when the samples are the file's own (lossless PCM); `None` when converted.
    pub bits: Option<u32>,
    pub frames: Option<u64>,
}

/// A track decoded outside Symphonia.
pub trait Native: Send + Sync {
    fn info(&self) -> &NativeInfo;
    /// Append the next stretch of audio to `out` (interleaved, -1..1). Returns the frames added;
    /// 0 means the track has ended.
    fn read(&mut self, out: &mut Vec<f64>) -> Result<usize, String>;
    /// Prepare to play from `frame`. Returns the frame reading will actually start at (at or
    /// before `frame`); the deck drops the difference.
    fn seek(&mut self, frame: u64) -> Result<u64, String>;
}

pub enum Opened {
    /// One of ours.
    Native(Box<dyn Native>),
    /// Not ours: the untouched source, for Symphonia.
    Other(Box<dyn MediaSource>),
}

/// A native reader for this file if it is APE or DSF; anything else is handed back.
pub fn open_native(mut source: Box<dyn MediaSource>, suffix: &str) -> Result<Opened, String> {
    let mut magic = [0u8; 4];
    let got = read_up_to(&mut source, &mut magic).map_err(|e| e.to_string())?;
    source.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let magic = &magic[..got];
    let suffix = suffix.to_ascii_lowercase();

    if magic == b"MAC " || (suffix == "ape" && magic.starts_with(b"ID3")) {
        return Ok(Opened::Native(Box::new(ape::Ape::open(source)?)));
    }
    if magic == b"DSD " {
        return Ok(Opened::Native(Box::new(dsf::Dsf::open(source)?)));
    }
    Ok(Opened::Other(source))
}

fn read_up_to(r: &mut impl Read, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut n = 0;
    while n < buf.len() {
        match r.read(&mut buf[n..])? {
            0 => break,
            k => n += k,
        }
    }
    Ok(n)
}

#[cfg(test)]
mod tests;
