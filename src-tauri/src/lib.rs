mod audio;
mod cast;
mod i18n;
mod discord;
mod firewall;
mod offline;
mod photos;
mod remote;
mod secrets;
mod updater;
#[cfg(desktop)]
mod media;
#[cfg(windows)]
mod thumbbar;

#[cfg(target_os = "android")]
mod android_media;
#[cfg(target_os = "android")]
use android_media as media;

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, State};

use audio::prefetch::Prefetcher;
use audio::{Command, DeviceInfo, DspConfig, Engine, EngineHandle, Options, OutputConfig, TrackReq};

struct AppState {
    engine: EngineHandle,
    discord: discord::Discord,
    prefetch: Prefetcher,
    cache_dir: PathBuf,
    offline: offline::Offline,
    remote: remote::Remote,
    cast: std::sync::Arc<cast::Cast>,
}

#[tauri::command]
fn discord_configure(state: State<AppState>, config: discord::DiscordConfig) {
    state.discord.configure(config);
}

#[tauri::command]
fn discord_update(state: State<AppState>, now: Option<discord::NowPlaying>) {
    state.discord.update(now);
}

#[tauri::command]
fn player_play(state: State<AppState>, track: TrackReq) {
    state.engine.send(Command::Play(track));
}

#[tauri::command]
fn player_set_next(state: State<AppState>, track: Option<TrackReq>) {
    state.engine.send(Command::SetNext(track));
}

#[tauri::command]
fn player_pause(state: State<AppState>) {
    state.engine.send(Command::Pause);
}

#[tauri::command]
fn player_resume(state: State<AppState>) {
    state.engine.send(Command::Resume);
}

#[tauri::command]
fn player_stop(state: State<AppState>) {
    state.engine.send(Command::Stop);
}

#[tauri::command]
fn player_seek(state: State<AppState>, position: f64) {
    state.engine.send(Command::Seek(position));
}

#[tauri::command]
fn player_set_volume(state: State<AppState>, volume: f64) {
    state.engine.send(Command::SetVolume(volume));
}

#[tauri::command]
fn player_set_dsp(state: State<AppState>, config: DspConfig) {
    state.engine.send(Command::SetDsp(config));
}

#[tauri::command]
fn player_set_visualizer(state: State<AppState>, on: bool) {
    state.engine.send(Command::SetVisualizer(on));
}

#[tauri::command]
fn player_reroute(state: State<AppState>) {
    state.engine.send(Command::Reroute);
}

#[tauri::command]
fn player_set_output(state: State<AppState>, config: OutputConfig) {
    state.engine.send(Command::SetOutput(config));
}

#[tauri::command]
fn player_set_options(state: State<AppState>, options: Options) {
    state.engine.send(Command::SetOptions(options));
}

#[tauri::command]
async fn list_output_devices(state: State<'_, AppState>) -> Result<Vec<DeviceInfo>, String> {
    Ok(state.engine.list_devices())
}

/// The queue Android Auto resumes when the car starts (`CarMode.kt` reads it): written whole to a
/// side file and renamed, so the car never reads half of it.
#[tauri::command]
fn car_queue_save(app: tauri::AppHandle, queue: String) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let file = dir.join("car-queue.json");
    let part = dir.join("car-queue.json.part");
    std::fs::write(&part, queue).map_err(|e| e.to_string())?;
    std::fs::rename(&part, &file).map_err(|e| e.to_string())
}

/// Heights of the phone's status bar and gesture bar in CSS px (zero on the desktop).
#[tauri::command]
fn safe_insets() -> serde_json::Value {
    #[cfg(target_os = "android")]
    let (top, bottom) = android_media::insets();
    #[cfg(not(target_os = "android"))]
    let (top, bottom) = (0.0f32, 0.0f32);
    serde_json::json!({ "top": top, "bottom": bottom })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheInfo {
    bytes: u64,
    files: u64,
    path: String,
}

#[tauri::command]
async fn cache_info(state: State<'_, AppState>) -> Result<CacheInfo, String> {
    let (bytes, files) = audio::source::cache_usage(&state.cache_dir);
    Ok(CacheInfo { bytes, files, path: state.cache_dir.to_string_lossy().into_owned() })
}

/// Download these tracks into the cache in the background, in order. Replaces the previous list.
#[tauri::command]
fn cache_prefetch(state: State<AppState>, tracks: Vec<TrackReq>, limit_mb: u64) {
    state.prefetch.set(tracks, limit_mb * 1024 * 1024);
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CacheKey {
    cache_key: String,
    #[serde(default)]
    suffix: String,
}

#[tauri::command]
async fn cache_contains(state: State<'_, AppState>, items: Vec<CacheKey>) -> Result<Vec<bool>, String> {
    Ok(items.iter().map(|i| audio::source::is_cached(&state.cache_dir, &i.cache_key, &i.suffix)).collect())
}

#[tauri::command]
async fn cache_open_dir(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    std::fs::create_dir_all(&state.cache_dir).map_err(|e| e.to_string())?;
    app.opener().open_path(state.cache_dir.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

/// Download these tracks for offline listening, in the background.
#[tauri::command]
fn offline_download(state: State<AppState>, tracks: Vec<TrackReq>) {
    state.offline.add(tracks);
}

#[tauri::command]
fn offline_cancel(state: State<AppState>) {
    state.offline.cancel();
}

#[tauri::command]
async fn offline_remove(state: State<'_, AppState>, items: Vec<CacheKey>) -> Result<(), String> {
    for i in &items {
        state.offline.remove(&i.cache_key, &i.suffix);
    }
    Ok(())
}

#[tauri::command]
async fn offline_contains(items: Vec<CacheKey>) -> Result<Vec<bool>, String> {
    Ok(items.iter().map(|i| offline::find(&i.cache_key, &i.suffix).is_some()).collect())
}

#[tauri::command]
async fn offline_usage(state: State<'_, AppState>) -> Result<CacheInfo, String> {
    let (bytes, files) = state.offline.usage();
    Ok(CacheInfo { bytes, files, path: String::new() })
}

/// Turn "control from a phone" on or off, with the tokens of phones paired before.
#[tauri::command]
fn remote_configure(state: State<AppState>, enabled: bool, tokens: Vec<String>) -> Result<(), String> {
    state.remote.configure(enabled, tokens)
}

/// What paired phones see: the current track and playback state.
#[tauri::command]
fn remote_state(state: State<AppState>, state_json: serde_json::Value) {
    state.remote.set_state(state_json);
}

/// Computers on the local network with remote control on.
#[tauri::command]
async fn remote_discover() -> Result<Vec<remote::Found>, String> {
    tauri::async_runtime::spawn_blocking(|| remote::discover(std::time::Duration::from_millis(1500)))
        .await
        .map_err(|e| e.to_string())
}

/// Is a Linux firewall keeping phones out of the remote's ports?
#[tauri::command(async)]
fn remote_firewall() -> firewall::Firewall {
    firewall::check()
}

/// Let phones in: open the remote's ports, after the system's administrator prompt.
#[tauri::command(async)]
fn remote_open_firewall() -> Result<(), String> {
    firewall::open()
}

/// This computer's address on the local network, to type into a phone when discovery fails.
#[tauri::command]
fn remote_address() -> Option<String> {
    // Connecting a UDP socket sends nothing; it only picks the interface a packet would leave by.
    let sock = std::net::UdpSocket::bind(("0.0.0.0", 0)).ok()?;
    sock.connect(("192.168.0.1", 9)).ok()?;
    Some(sock.local_addr().ok()?.ip().to_string())
}

/// Network speakers and TVs (UPnP / DLNA) that can play a track themselves.
#[tauri::command]
async fn cast_discover(state: State<'_, AppState>) -> Result<Vec<cast::Renderer>, String> {
    let cast = state.cast.clone();
    tauri::async_runtime::spawn_blocking(move || cast.discover(std::time::Duration::from_millis(2500))).await.map_err(|e| e.to_string())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn cast_play(state: State<'_, AppState>, id: String, url: String, mime: String, title: String, artist: String, album: String, cover: String, duration: f64) -> Result<(), String> {
    let cast = state.cast.clone();
    tauri::async_runtime::spawn_blocking(move || cast.play(&id, &url, &mime, &title, &artist, &album, &cover, duration)).await.map_err(|e| e.to_string())?
}

/// "pause", "resume", "stop", "seek" (seconds) or "volume" (0..1) on a renderer.
#[tauri::command]
async fn cast_control(state: State<'_, AppState>, id: String, action: String, value: f64) -> Result<(), String> {
    let cast = state.cast.clone();
    tauri::async_runtime::spawn_blocking(move || cast.control(&id, &action, value)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn cast_status(state: State<'_, AppState>, id: String) -> Result<cast::Status, String> {
    let cast = state.cast.clone();
    tauri::async_runtime::spawn_blocking(move || cast.status(&id)).await.map_err(|e| e.to_string())?
}

/// A public photo of an artist the server has no picture for.
#[tauri::command]
async fn artist_photo(name: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || photos::find(&name)).await.map_err(|e| e.to_string())
}

/// Save a picture (the year's summary) to the Downloads folder and show it there.
#[tauri::command]
async fn save_picture(app: tauri::AppHandle, name: String, bytes: Vec<u8>) -> Result<String, String> {
    let safe: String = name.chars().filter(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ')).collect();
    if safe.is_empty() || !safe.ends_with(".png") {
        return Err("bad name".into());
    }
    let dir = app.path().download_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(safe);
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    #[cfg(desktop)]
    {
        use tauri_plugin_opener::OpenerExt;
        let _ = app.opener().reveal_item_in_dir(&path);
    }
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
async fn cache_clear(state: State<'_, AppState>) -> Result<(), String> {
    audio::source::clear_cache(&state.cache_dir);
    Ok(())
}

/// `window.__LUMEN_PLATFORM__` (and `__LUMEN_MOBILE__` on phones) for `src/lib/platform.ts`.
fn platform_script() -> String {
    let os = if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "windows"
    };
    let mobile = if cfg!(mobile) { " window.__LUMEN_MOBILE__ = true;" } else { "" };
    format!("window.__LUMEN_PLATFORM__ = {{ os: '{os}', update: '{}' }};{mobile}", updater::update_kind())
}

/// Known trouble of WebKitGTK (the Linux web view) with NVIDIA's own driver: its DMA-BUF
/// renderer stutters, draws nothing or falls back to the CPU, and on Wayland the driver's explicit
/// sync freezes frames. Both have switches that must be set before the web view starts; a value
/// the user set themselves wins.
#[cfg(target_os = "linux")]
fn linux_webview_workarounds() {
    let nvidia = std::path::Path::new("/proc/driver/nvidia/version").exists();
    if !nvidia {
        return;
    }
    let set = |key: &str| {
        if std::env::var_os(key).is_none() {
            // SAFETY: called first thing in `run`, before any other thread exists.
            unsafe { std::env::set_var(key, "1") };
        }
    };
    set("WEBKIT_DISABLE_DMABUF_RENDERER");
    if std::env::var_os("WAYLAND_DISPLAY").is_some() {
        set("__NV_DISABLE_EXPLICIT_SYNC");
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    linux_webview_workarounds();
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            // A second launch just brings the running player to the front.
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build());
    // Tell the interface where it runs before any of its code loads (the user agent is not a
    // reliable signal inside the app's WebView).
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry>::new("lumen-platform")
            .js_init_script(platform_script())
            .build(),
    );
    builder
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            #[cfg(target_os = "android")]
            android_media::init(app.handle());
            let cache_dir = app.path().app_cache_dir()?.join("stream");
            audio::loudness::init(app.path().app_data_dir()?.join("loudness"));
            let handle = app.handle().clone();
            let engine = Engine::spawn(cache_dir.clone(), move |event| {
                let _ = handle.emit("player", event);
            });
            let handle = app.handle().clone();
            let prefetch = Prefetcher::spawn(cache_dir.clone(), move |event| {
                let _ = handle.emit("cache", event);
            });
            let handle = app.handle().clone();
            let discord = discord::Discord::spawn(move |status| {
                let _ = handle.emit("discord", status);
            });
            let handle = app.handle().clone();
            let offline = offline::Offline::spawn(app.path().app_data_dir()?.join("offline"), cache_dir.clone(), move |event| {
                let _ = handle.emit("offline", event);
            });
            let handle = app.handle().clone();
            let remote = remote::Remote::new(move |event| {
                let _ = handle.emit("remote", event);
            });
            app.manage(AppState { engine, discord, prefetch, cache_dir, offline, remote, cast: Default::default() });
            #[cfg(desktop)]
            {
                app.manage(media::Media::default());
                media::init_controls(app.handle());
                media::init_tray(app.handle())?;
                #[cfg(windows)]
                thumbbar::init(app.handle());
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            player_play,
            player_set_next,
            player_pause,
            player_resume,
            player_stop,
            player_seek,
            player_set_volume,
            player_set_dsp,
            player_set_output,
            player_set_visualizer,
            player_reroute,
            i18n::set_language,
            player_set_options,
            list_output_devices,
            cache_info,
            cache_clear,
            secrets::secret_set,
            secrets::secret_get,
            secrets::secret_delete,
            cache_prefetch,
            discord_configure,
            discord_update,
            cache_contains,
            cache_open_dir,
            media::media_update,
            media::auto_ready,
            media::auto_items,
            safe_insets,
            car_queue_save,
            updater::update_install,
            offline_download,
            offline_cancel,
            offline_remove,
            offline_contains,
            offline_usage,
            remote_configure,
            remote_state,
            remote_discover,
            remote_address,
            remote_firewall,
            remote_open_firewall,
            save_picture,
            cast_discover,
            cast_play,
            cast_control,
            cast_status,
            artist_photo,
        ])
        .run(tauri::generate_context!())
        .expect("error while running SoSamb0 Music");
}
