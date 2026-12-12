//! Updating from a GitHub release: download the file, check it against the SHA-256 GitHub
//! published for it, then hand it over.
//!
//! - Windows: run the installer in passive mode and quit. It replaces the program and starts it
//!   again (`/P /UPDATE /R`), keeping settings, sign-in and cache.
//! - Linux, AppImage: download the new AppImage next to the running one, put it in its place
//!   (same path, so shortcuts keep working), start it and quit. The .deb, or an AppImage in a
//!   folder the user can't write to, gets a link to the release page instead (`update_kind`).
//! - Android: open the APK in the system installer, which updates the app in place (same signing
//!   key) and keeps its data. The first time Android asks to allow installs from this app.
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

/// The release file for this platform.
fn file_name(version: &str) -> String {
    if cfg!(target_os = "android") {
        format!("SoSamb0-Music-{version}-arm64.apk")
    } else if cfg!(target_os = "linux") {
        format!("SoSamb0-Music-{version}-x86_64.AppImage")
    } else {
        format!("SoSamb0-Music-{version}-setup.exe")
    }
}

/// How this copy of the app gets a new version; see `UpdateKind` in `src/lib/platform.ts`.
pub fn update_kind() -> &'static str {
    if cfg!(target_os = "android") {
        "apk"
    } else if cfg!(target_os = "linux") {
        #[cfg(target_os = "linux")]
        if appimage_target().is_some() {
            return "appimage";
        }
        "manual"
    } else {
        "installer"
    }
}

/// The running AppImage, when its folder lets us put a new one in its place.
#[cfg(target_os = "linux")]
fn appimage_target() -> Option<std::path::PathBuf> {
    let path = std::path::PathBuf::from(std::env::var_os("APPIMAGE").filter(|v| !v.is_empty())?);
    if !path.is_file() {
        return None;
    }
    let dir = std::ffi::CString::new(path.parent()?.as_os_str().as_encoded_bytes()).ok()?;
    // SAFETY: a valid NUL-terminated path; access() only reads it.
    let writable = unsafe { libc::access(dir.as_ptr(), libc::W_OK) } == 0;
    writable.then_some(path)
}

/// Put the downloaded AppImage `new` in place of `target` (same folder, so the rename is atomic).
#[cfg(target_os = "linux")]
fn replace_appimage(new: &std::path::Path, target: &std::path::Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(new, std::fs::Permissions::from_mode(0o755)).map_err(|e| e.to_string())?;
    std::fs::rename(new, target).map_err(|e| {
        let _ = std::fs::remove_file(new);
        format!("{}: {e}", crate::i18n::tr("не удалось заменить AppImage", "couldn't replace the AppImage"))
    })
}

fn download(app: &AppHandle, dir: &std::path::Path, version: &str, sha256: &str) -> Result<std::path::PathBuf, String> {
    let name = file_name(version);
    // The AppImage is downloaded next to the running one under a hidden name, then renamed.
    let save_as = if cfg!(target_os = "linux") { format!(".{name}.part") } else { name.clone() };
    fetch_verified(version, &name, dir, &save_as, sha256, |done, total| {
        let _ = app.emit("update-progress", Progress { done, total });
    })
}

fn file_sha256(path: &std::path::Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    let mut file = std::fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher).ok()?;
    Some(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

fn fetch_verified(
    version: &str,
    name: &str,
    dir: &std::path::Path,
    save_as: &str,
    sha256: &str,
    progress: impl Fn(u64, u64),
) -> Result<std::path::PathBuf, String> {
    use sha2::{Digest, Sha256};
    use std::io::{Read, Write};
    use std::time::Duration;

    let path = dir.join(save_as);
    // Downloaded before (Android stopped at its permission screen the first time): use it again.
    if file_sha256(&path).is_some_and(|got| got.eq_ignore_ascii_case(sha256)) {
        return Ok(path);
    }
    let url = format!("https://github.com/{REPO}/releases/download/v{version}/{name}");
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(15)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .user_agent("SoSamb0-Music")
        .build()
        .into();
    let resp = agent.get(&url).call().map_err(|e| format!("{}: {e}", crate::i18n::tr("не удалось скачать обновление", "couldn't download the update")))?;
    let total = resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);

    let mut file = std::fs::File::create(&path).map_err(|e| e.to_string())?;
    let mut reader = resp.into_body().into_reader();
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut done = 0u64;
    let mut reported = 0u64;
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("{}: {e}", crate::i18n::tr("загрузка прервалась", "the download broke off")))?;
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
        return Err(crate::i18n::tr("файл обновления повреждён (контрольная сумма не совпала)", "the update file is damaged (checksum mismatch)").into());
    }
    Ok(path)
}

/// Download version `version` of the installer, verify it and start it; the app then quits.
#[tauri::command]
pub async fn update_install(app: AppHandle, version: String, sha256: String) -> Result<(), String> {
    if !valid_version(&version) || !valid_sha256(&sha256) {
        return Err(crate::i18n::tr("неверные данные обновления", "invalid update data").into());
    }
    #[cfg(target_os = "linux")]
    {
        let Some(target) = appimage_target() else {
            return Err(crate::i18n::tr("скачайте обновление со страницы релиза", "download the update from the release page").into());
        };
        let dir = target.parent().map(std::path::Path::to_path_buf).unwrap_or_default();
        let handle = app.clone();
        let path = tauri::async_runtime::spawn_blocking(move || download(&handle, &dir, &version, &sha256))
            .await
            .map_err(|e| e.to_string())??;
        replace_appimage(&path, &target)?;
        // Start the new version once this one has quit (only one copy may run at a time). The
        // shell must not inherit the libraries of this AppImage's mount, which goes away with it.
        std::process::Command::new("/bin/sh")
            .args(["-c", "while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; exec \"$2\"", "sh"])
            .arg(std::process::id().to_string())
            .arg(&target)
            .env_remove("LD_LIBRARY_PATH")
            .env_remove("APPDIR")
            .env_remove("APPIMAGE")
            .spawn()
            .map_err(|e| format!("{}: {e}", crate::i18n::tr("не удалось перезапустить плеер", "couldn't restart the player")))?;
        app.exit(0);
        Ok(())
    }
    #[cfg(windows)]
    {
        let handle = app.clone();
        let dir = std::env::temp_dir();
        let path = tauri::async_runtime::spawn_blocking(move || download(&handle, &dir, &version, &sha256))
            .await
            .map_err(|e| e.to_string())??;
        std::process::Command::new(&path)
            .args(["/P", "/UPDATE", "/R"])
            .spawn()
            .map_err(|e| format!("{}: {e}", crate::i18n::tr("не удалось запустить установщик", "couldn't start the installer")))?;
        // Give the installer a moment to start, then free the program files for it.
        std::thread::sleep(std::time::Duration::from_millis(600));
        app.exit(0);
        Ok(())
    }
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("updates");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        // Older downloads are no longer needed.
        let keep = file_name(&version);
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            if entry.file_name().to_string_lossy() != keep {
                let _ = std::fs::remove_file(entry.path());
            }
        }
        let handle = app.clone();
        let path = tauri::async_runtime::spawn_blocking(move || download(&handle, &dir, &version, &sha256))
            .await
            .map_err(|e| e.to_string())??;
        crate::android_media::install_apk(&path.to_string_lossy())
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

    #[cfg(target_os = "linux")]
    fn temp_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("lumen-update-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn replace_appimage_swaps_and_makes_executable() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp_dir("swap");
        let (new, target) = (dir.join(".new.part"), dir.join("SoSamb0-Music.AppImage"));
        std::fs::write(&new, b"new").unwrap();
        std::fs::write(&target, b"old").unwrap();
        replace_appimage(&new, &target).unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
        assert!(!new.exists());
        assert_ne!(std::fs::metadata(&target).unwrap().permissions().mode() & 0o100, 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn replace_refuses_unwritable_target() {
        use std::os::unix::fs::PermissionsExt;
        let (a, b) = (temp_dir("ro-target"), temp_dir("ro-new"));
        let (new, target) = (b.join(".new.part"), a.join("SoSamb0-Music.AppImage"));
        std::fs::write(&new, b"new").unwrap();
        std::fs::write(&target, b"old").unwrap();
        std::fs::set_permissions(&a, std::fs::Permissions::from_mode(0o555)).unwrap();
        let result = replace_appimage(&new, &target);
        std::fs::set_permissions(&a, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(result.is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"old");
        let _ = std::fs::remove_dir_all(&a);
        let _ = std::fs::remove_dir_all(&b);
    }

    /// Downloads the real 0.1.1 installer from GitHub. `cargo test --lib -- --ignored updater`
    #[test]
    #[ignore]
    #[cfg(windows)]
    fn downloads_and_verifies_a_release() {
        let good = "1a539a53b2b75eb53301364469f4455adcc60925e6a5dfdc1bb2a5e74eed5282";
        let (name, dir) = (file_name("0.1.1"), std::env::temp_dir());
        let path = fetch_verified("0.1.1", &name, &dir, &name, good, |_, _| {}).expect("download");
        assert!(std::fs::metadata(&path).unwrap().len() > 1_000_000);
        // A second call finds the verified file and does not download again.
        assert_eq!(fetch_verified("0.1.1", &name, &dir, &name, good, |_, _| panic!("downloaded again")).unwrap(), path);
        let _ = std::fs::remove_file(&path);
        let bad = "0".repeat(64);
        assert!(fetch_verified("0.1.1", &name, &dir, &name, &bad, |_, _| {}).is_err());
    }
}
