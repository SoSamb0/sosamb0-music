//! Live streams (internet radio): endless, not seekable, never written to disk. A background thread
//! reads the HTTP stream into a bounded buffer in memory; the deck decodes only when enough is
//! buffered (`LiveBuf::available`), so a slow network never blocks the engine thread.

use std::collections::VecDeque;
use std::io::{self, Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use symphonia::core::io::MediaSource;

/// Buffered bytes the deck wants before it decodes (about 2 s of a 128 kbit/s stream).
pub const MIN_AHEAD: usize = 32 * 1024;
/// While paused the stream keeps arriving; beyond this the oldest audio is dropped.
const MAX_BUFFER: usize = 8 * 1024 * 1024;

#[derive(Default)]
struct State {
    buf: VecDeque<u8>,
    ended: bool,
    error: Option<String>,
}

#[derive(Default)]
pub struct LiveBuf {
    state: Mutex<State>,
    ready: Condvar,
    closed: AtomicBool,
}

impl LiveBuf {
    pub fn available(&self) -> usize {
        self.state.lock().unwrap().buf.len()
    }

    /// The stream ended or failed; whatever is buffered is all there will be.
    pub fn finished(&self) -> bool {
        self.state.lock().unwrap().ended
    }

    pub fn error(&self) -> Option<String> {
        self.state.lock().unwrap().error.clone()
    }

    fn push(&self, data: &[u8]) {
        let mut s = self.state.lock().unwrap();
        s.buf.extend(data);
        let excess = s.buf.len().saturating_sub(MAX_BUFFER);
        if excess > 0 {
            s.buf.drain(..excess);
        }
        self.ready.notify_all();
    }

    fn end(&self, error: Option<String>) {
        let mut s = self.state.lock().unwrap();
        s.ended = true;
        s.error = error;
        self.ready.notify_all();
    }
}

/// What the decoder reads from. Dropping it stops the download.
pub struct LiveSource {
    buf: Arc<LiveBuf>,
}

impl Drop for LiveSource {
    fn drop(&mut self) {
        self.buf.closed.store(true, Ordering::Relaxed);
    }
}

impl Read for LiveSource {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let mut s = self.buf.state.lock().unwrap();
        while s.buf.is_empty() && !s.ended {
            s = self.buf.ready.wait_timeout(s, Duration::from_millis(250)).unwrap().0;
            if self.buf.closed.load(Ordering::Relaxed) {
                return Ok(0);
            }
        }
        let n = out.len().min(s.buf.len());
        for (dst, src) in out.iter_mut().zip(s.buf.drain(..n)) {
            *dst = src;
        }
        Ok(n)
    }
}

impl Seek for LiveSource {
    fn seek(&mut self, _: SeekFrom) -> io::Result<u64> {
        Err(io::Error::new(io::ErrorKind::Unsupported, "a live stream cannot seek"))
    }
}

impl MediaSource for LiveSource {
    fn is_seekable(&self) -> bool {
        false
    }

    fn byte_len(&self) -> Option<u64> {
        None
    }
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(10)))
        .timeout_recv_response(Some(Duration::from_secs(15)))
        .user_agent("SoSamb0-Music")
        .build()
        .into()
}

/// A station URL may point at a playlist (.m3u / .pls) rather than the stream: take its first entry.
fn first_stream_url(text: &str) -> Option<String> {
    text.lines()
        .map(str::trim)
        .map(|l| l.split_once('=').filter(|(k, _)| k.to_ascii_lowercase().starts_with("file")).map_or(l, |(_, v)| v.trim()))
        .find(|l| l.starts_with("http://") || l.starts_with("https://"))
        .map(str::to_string)
}

/// Start receiving a live stream.
pub fn open(url: &str) -> Result<(LiveSource, Arc<LiveBuf>), String> {
    let agent = agent();
    let mut target = url.to_string();
    let mut response = None;
    for _ in 0..3 {
        let resp = agent.get(&target).call().map_err(|e| format!("{}: {e}", crate::i18n::tr("радио не отвечает", "the radio isn't responding")))?;
        let kind = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
        let lower = target.to_ascii_lowercase();
        let playlist = kind.contains("mpegurl") || kind.contains("scpls") || lower.ends_with(".m3u") || lower.ends_with(".m3u8") || lower.ends_with(".pls");
        if !playlist {
            response = Some(resp);
            break;
        }
        let mut text = String::new();
        resp.into_body().into_reader().take(64 * 1024).read_to_string(&mut text).map_err(|e| e.to_string())?;
        if text.contains("#EXT-X-") {
            return Err(crate::i18n::tr("эта станция вещает в формате HLS, он пока не поддерживается", "this station streams in HLS, which isn't supported yet").into());
        }
        target = first_stream_url(&text).ok_or(crate::i18n::tr("в плейлисте станции нет ссылки на поток", "the station's playlist has no stream link"))?;
    }
    let resp = response.ok_or(crate::i18n::tr("слишком много вложенных плейлистов", "too many nested playlists"))?;

    let buf = Arc::new(LiveBuf::default());
    let feed = buf.clone();
    std::thread::Builder::new()
        .name("live-stream".into())
        .spawn(move || {
            let mut reader = resp.into_body().into_reader();
            let mut chunk = vec![0u8; 16 * 1024];
            loop {
                if feed.closed.load(Ordering::Relaxed) {
                    return;
                }
                match reader.read(&mut chunk) {
                    Ok(0) => return feed.end(None),
                    Ok(n) => feed.push(&chunk[..n]),
                    Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                    Err(e) => return feed.end(Some(format!("{}: {e}", crate::i18n::tr("поток прервался", "the stream broke off")))),
                }
            }
        })
        .map_err(|e| e.to_string())?;
    Ok((LiveSource { buf: buf.clone() }, buf))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_stream_in_playlists() {
        assert_eq!(first_stream_url("#EXTM3U\n#EXTINF:-1,Radio\nhttp://a.example/stream\n").as_deref(), Some("http://a.example/stream"));
        assert_eq!(first_stream_url("[playlist]\nNumberOfEntries=1\nFile1=https://b.example/live.mp3\nTitle1=B\n").as_deref(), Some("https://b.example/live.mp3"));
        assert_eq!(first_stream_url("nothing here"), None);
    }

    #[test]
    fn reads_what_arrives_and_ends_cleanly() {
        let buf = Arc::new(LiveBuf::default());
        let mut src = LiveSource { buf: buf.clone() };
        buf.push(b"hello");
        let mut out = [0u8; 8];
        assert_eq!(src.read(&mut out).unwrap(), 5);
        assert_eq!(&out[..5], b"hello");
        buf.end(None);
        assert_eq!(src.read(&mut out).unwrap(), 0);
        assert!(src.seek(SeekFrom::Start(0)).is_err());
    }
}
