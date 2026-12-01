//! Updating the Windows app from a GitHub release: download the installer, check it against the
//! SHA-256 GitHub published for it, run it in passive mode and quit. The installer replaces the
//! program and starts it again (`/P /UPDATE /R`), keeping settings, sign-in and cache.
//!
//! Only this project's own release files can be fetched: the URL is built here from the version
//! number, never taken from the interface.

use serde::Serialize;
use tauri::{AppHandle, Emitter};

const REPO: &str = "SoSamb0/sosamb0-music";

#[derive(Clone, Serialize)]
struct Progress {
    done: u64,
    total: u64,
}

fn valid_version(v: &str) -> bool {
    let parts: Vec<&str> = v.split('.').collect();
    parts.len() == 3 && parts.iter().all(|p| !p.is_empty() && p.len() <= 5 && p.chars().all(|c| c.is_ascii_digit()))
}

fn valid_sha256(h: &str) -> bool {
    h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit())
}

#[cfg(desktop)]
fn download(app: &AppHandle, version: &str, sha256: &str) -> Result<std::path::PathBuf, String> {
    fetch_verified(version, sha256, |done, total| {
        let _ = app.emit("update-progress", Progress { done, total });
    })
}

#[cfg(desktop)]
fn fetch_verified(version: &str, sha256: &str, progress: impl Fn(u64, u64)) -> Result<std::path::PathBuf, String> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Write};
    use std::time::Duration;

    let name = format!("SoSamb0-Music-{version}-setup.exe");
    let url = format!("https://github.com/{REPO}/releases/download/v{version}/{name}");
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .user_agent("SoSamb0-Music")
        .build()
        .into();
    let resp = agent.get(&url).call().map_err(|e| format!("не удалось скачать обновление: {e}"))?;
    let total = resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);

    let path = std::env::temp_dir().join(&name);
    let mut file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    let mut reader = resp.into_body().into_reader();
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut done = 0u64;
    let mut reported = 0u64;
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("загрузка прервалась: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as u64;
        if done - reported >= 256 * 1024 {
            reported = done;
            progress(done, total);
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    drop(file);
    progress(done, total.max(done));

    let got: String = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if !got.eq_ignore_ascii_case(sha256) {
        let _ = std::fs::remove_file(&path);
        return Err("файл обновления повреждён (контрольная сумма не совпала)".into());
    }
    Ok(path)
}

/// Download version `version` of the installer, verify it and start it; the app then quits.
#[tauri::command]
pub async fn update_install(app: AppHandle, version: String, sha256: String) -> Result<(), String> {
    if !valid_version(&version) || !valid_sha256(&sha256) {
        return Err("неверные данные обновления".into());
    }
    #[cfg(desktop)]
    {
        let handle = app.clone();
        let path = tauri::async_runtime::spawn_blocking(move || download(&handle, &version, &sha256))
            .await
            .map_err(|e| e.to_string())??;
        std::process::Command::new(&path)
            .args(["/P", "/UPDATE", "/R"])
            .spawn()
            .map_err(|e| format!("не удалось запустить установщик: {e}"))?;
        // Give the installer a moment to start, then free the program files for it.
        std::thread::sleep(std::time::Duration::from_millis(600));
        app.exit(0);
        Ok(())
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err("на телефоне обновление ставится из скачанного APK".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_plain_versions_and_hashes() {
        assert!(valid_version("0.1.12"));
        assert!(!valid_version("0.1"));
        assert!(!valid_version("0.1.1/../../x"));
        assert!(!valid_version("1.2.3-beta"));
        assert!(valid_sha256(&"a".repeat(64)));
        assert!(!valid_sha256("sha256:abc"));
    }

    /// Downloads the real 0.1.1 installer from GitHub. `cargo test --lib -- --ignored updater`
    #[test]
    #[ignore]
    #[cfg(desktop)]
    fn downloads_and_verifies_a_release() {
        let good = "1a539a53b2b75eb53301364469f4455adcc60925e6a5dfdc1bb2a5e74eed5282";
        let path = fetch_verified("0.1.1", good, |_, _| {}).expect("download");
        assert!(std::fs::metadata(&path).unwrap().len() > 1_000_000);
        let _ = std::fs::remove_file(&path);
        let bad = "0".repeat(64);
        assert!(fetch_verified("0.1.1", &bad, |_, _| {}).is_err());
    }
}
