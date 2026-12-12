//! Tracks downloaded for offline listening. They live in their own folder (app data, not the
//! cache), so neither the cache size limit nor "clear cache" ever removes them, and the player
//! looks there first (`find`) before going to the cache or the network.

use crate::audio::TrackReq;
use parking_lot::{Condvar, Mutex};
use serde::Serialize;
use std::collections::VecDeque;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

static DIR: OnceLock<PathBuf> = OnceLock::new();

fn sanitize(key: &str) -> String {
    key.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect()
}

fn path_in(dir: &Path, key: &str, suffix: &str) -> Option<PathBuf> {
    if key.is_empty() {
        return None;
    }
    let ext = if suffix.is_empty() { "bin".to_string() } else { sanitize(suffix) };
    Some(dir.join(format!("{}.{}", sanitize(key), ext)))
}

/// The downloaded copy of a track, if there is one.
pub fn find(key: &str, suffix: &str) -> Option<PathBuf> {
    path_in(DIR.get()?, key, suffix).filter(|p| p.is_file())
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum OfflineEvent {
    /// One track finished (or was already there).
    Done { key: String },
    Failed { key: String, message: String },
    /// Bytes of the track being downloaded now.
    Progress { key: String, done: u64, total: u64 },
    /// Nothing left to download.
    Idle,
}

struct Shared {
    queue: Mutex<VecDeque<TrackReq>>,
    wake: Condvar,
    cache_dir: PathBuf,
}

pub struct Offline {
    shared: Arc<Shared>,
}

impl Offline {
    pub fn spawn(dir: PathBuf, cache_dir: PathBuf, emit: impl Fn(OfflineEvent) + Send + Sync + 'static) -> Offline {
        let _ = fs::create_dir_all(&dir);
        // Interrupted downloads from an earlier run.
        if let Ok(entries) = fs::read_dir(&dir) {
            for e in entries.flatten() {
                if e.path().extension().is_some_and(|x| x == "part") {
                    let _ = fs::remove_file(e.path());
                }
            }
        }
        let _ = DIR.set(dir);
        let shared = Arc::new(Shared { queue: Mutex::new(VecDeque::new()), wake: Condvar::new(), cache_dir });
        let worker = shared.clone();
        std::thread::Builder::new()
            .name("offline".into())
            .spawn(move || run(worker, emit))
            .expect("offline thread");
        Offline { shared }
    }

    /// Add tracks to the download list (ones already queued are not added twice).
    pub fn add(&self, tracks: Vec<TrackReq>) {
        let mut q = self.shared.queue.lock();
        for t in tracks {
            if !q.iter().any(|x| x.cache_key == t.cache_key) {
                q.push_back(t);
            }
        }
        self.shared.wake.notify_one();
    }

    /// Drop everything still waiting (the track in progress finishes).
    pub fn cancel(&self) {
        self.shared.queue.lock().clear();
    }

    pub fn remove(&self, key: &str, suffix: &str) {
        self.shared.queue.lock().retain(|t| t.cache_key != key);
        if let Some(p) = find(key, suffix) {
            let _ = fs::remove_file(p);
        }
    }

    /// Total size and number of downloaded tracks.
    pub fn usage(&self) -> (u64, u64) {
        let Some(dir) = DIR.get() else { return (0, 0) };
        let Ok(entries) = fs::read_dir(dir) else { return (0, 0) };
        entries
            .flatten()
            .filter(|e| e.path().extension().is_none_or(|x| x != "part"))
            .filter_map(|e| e.metadata().ok().filter(|m| m.is_file()).map(|m| m.len()))
            .fold((0, 0), |(s, n), len| (s + len, n + 1))
    }
}

fn run(shared: Arc<Shared>, emit: impl Fn(OfflineEvent)) {
    loop {
        let next = {
            let mut q = shared.queue.lock();
            loop {
                if let Some(t) = q.pop_front() {
                    break t;
                }
                shared.wake.wait(&mut q);
            }
        };
        let key = next.cache_key.clone();
        match store(&shared, &next, &emit) {
            Ok(()) => emit(OfflineEvent::Done { key }),
            Err(message) => emit(OfflineEvent::Failed { key, message }),
        }
        if shared.queue.lock().is_empty() {
            emit(OfflineEvent::Idle);
        }
    }
}

fn store(shared: &Shared, req: &TrackReq, emit: &impl Fn(OfflineEvent)) -> Result<(), String> {
    let dir = DIR.get().ok_or("no folder")?;
    let dest = path_in(dir, &req.cache_key, &req.suffix).ok_or("no key")?;
    if dest.is_file() {
        return Ok(());
    }
    let part = dest.with_extension("part");
    // Already fully in the stream cache: copy it instead of downloading again.
    if let Some(cached) = path_in(&shared.cache_dir, &req.cache_key, &req.suffix).filter(|p| p.is_file()) {
        fs::copy(&cached, &part).map_err(|e| e.to_string())?;
        return fs::rename(&part, &dest).map_err(|e| e.to_string());
    }
    let result = download(req, &part, emit);
    match result {
        Ok(()) => {
            fs::rename(&part, &dest).map_err(|e| e.to_string())?;
            crate::audio::loudness::request(&req.cache_key, &dest, &req.suffix);
            Ok(())
        }
        Err(e) => {
            let _ = fs::remove_file(&part);
            Err(e)
        }
    }
}

fn download(req: &TrackReq, part: &Path, emit: &impl Fn(OfflineEvent)) -> Result<(), String> {
    let agent = crate::audio::source::stream_agent();
    let resp = agent.get(&req.url).call().map_err(|e| format!("{}: {e}", crate::i18n::tr("нет связи с сервером", "no connection to the server")))?;
    // Subsonic reports errors as a 200 response carrying JSON or XML.
    let kind = resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    if kind.contains("json") || kind.contains("xml") {
        return Err(crate::i18n::tr("сервер не отдал файл", "the server didn't send the file").into());
    }
    let total = resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let mut reader = resp.into_body().into_reader();
    let mut file = fs::File::create(part).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 128 * 1024];
    let (mut done, mut reported) = (0u64, 0u64);
    loop {
        let n = match reader.read(&mut buf) {
            Ok(n) if n > 0 || total == 0 || done >= total => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            // Dropped mid-file (or closed early): carry on from the byte it stopped at.
            result => {
                let broke = match result {
                    Err(e) => e.to_string(),
                    Ok(_) => "connection closed early".into(),
                };
                if total == 0 {
                    return Err(format!("{}: {broke}", crate::i18n::tr("загрузка прервалась", "the download broke off")));
                }
                reader = crate::audio::source::resume(&agent, &req.url, done, total, &|| false, &std::thread::sleep)
                    .map_err(|e| format!("{}: {broke}; {e}", crate::i18n::tr("загрузка прервалась", "the download broke off")))?;
                continue;
            }
        };
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as u64;
        if done - reported >= 512 * 1024 {
            reported = done;
            emit(OfflineEvent::Progress { key: req.cache_key.clone(), done, total });
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    if total > 0 && done < total {
        return Err(crate::i18n::tr("файл скачался не полностью", "the file didn't download completely").into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::mpsc;

    /// A one-request HTTP server answering with `body` and `content_type`.
    fn serve(body: Vec<u8>, content_type: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            if let Ok((mut s, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = s.read(&mut buf);
                let head = format!("HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = s.write_all(head.as_bytes());
                let _ = s.write_all(&body);
            }
        });
        format!("http://{addr}/rest/stream")
    }

    fn req(url: String, key: &str) -> TrackReq {
        serde_json::from_value(serde_json::json!({
            "token": 0, "url": url, "cacheKey": key, "suffix": "flac", "duration": 1.0, "albumId": "", "replayGain": {}
        }))
        .unwrap()
    }

    #[test]
    fn downloads_to_the_offline_folder_and_is_found() {
        let root = std::env::temp_dir().join(format!("lumen-offline-test-{}", std::process::id()));
        let dir = root.join("offline");
        let cache = root.join("cache");
        let _ = fs::create_dir_all(&cache);
        let (tx, rx) = mpsc::channel();
        let off = Offline::spawn(dir.clone(), cache, move |e| {
            let _ = tx.send(e);
        });
        let body: Vec<u8> = (0..700_000u32).map(|i| (i % 251) as u8).collect();
        off.add(vec![req(serve(body.clone(), "audio/flac"), "srv_song1")]);
        off.add(vec![req(serve(b"{\"subsonic-response\":{}}".to_vec(), "application/json"), "srv_song2")]);

        let mut done = vec![];
        let mut failed = vec![];
        while done.len() + failed.len() < 2 {
            match rx.recv_timeout(Duration::from_secs(10)).expect("event") {
                OfflineEvent::Done { key } => done.push(key),
                OfflineEvent::Failed { key, .. } => failed.push(key),
                _ => {}
            }
        }
        assert_eq!(done, ["srv_song1"]);
        assert_eq!(failed, ["srv_song2"], "a Subsonic error reply must not be stored as audio");
        let path = find("srv_song1", "flac").expect("downloaded file");
        assert_eq!(fs::read(&path).unwrap(), body);
        assert!(find("srv_song2", "flac").is_none());
        assert_eq!(off.usage().1, 1);
        off.remove("srv_song1", "flac");
        assert!(find("srv_song1", "flac").is_none());
        let _ = fs::remove_dir_all(&root);
    }

    /// Two answers: the first breaks off at `cut` bytes, the second sends the rest for "bytes=cut-".
    fn serve_dropping(body: Vec<u8>, cut: usize) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for n in 0..2 {
                let Ok((mut s, _)) = listener.accept() else { return };
                let mut buf = [0u8; 2048];
                let got = s.read(&mut buf).unwrap_or(0);
                let head = String::from_utf8_lossy(&buf[..got]).to_ascii_lowercase();
                if n == 0 {
                    let h = format!("HTTP/1.1 200 OK\r\nContent-Type: audio/flac\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                    let _ = s.write_all(h.as_bytes());
                    let _ = s.write_all(&body[..cut]);
                } else {
                    assert!(head.contains(&format!("range: bytes={cut}-")), "must ask for the rest only");
                    let h = format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Type: audio/flac\r\nContent-Range: bytes {cut}-{}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len() - 1,
                        body.len(),
                        body.len() - cut
                    );
                    let _ = s.write_all(h.as_bytes());
                    let _ = s.write_all(&body[cut..]);
                }
            }
        });
        format!("http://{addr}/rest/stream")
    }

    #[test]
    fn a_dropped_download_resumes() {
        let part = std::env::temp_dir().join(format!("lumen-offline-resume-{}.part", std::process::id()));
        let body: Vec<u8> = (0..400_000u32).map(|i| (i * 3 % 251) as u8).collect();
        download(&req(serve_dropping(body.clone(), 150_000), "srv_drop"), &part, &|_| {}).expect("download resumes");
        assert_eq!(fs::read(&part).unwrap(), body);
        let _ = fs::remove_file(&part);
    }
}

