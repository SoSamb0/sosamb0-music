//! Bridge to the Android media session (`MediaBridge.kt` in gen/android): lock screen and
//! notification controls, headset buttons, audio focus, the foreground playback service.
//!
//! The interface reports what is playing with `media_update` (the same command the Windows
//! controls use); Kotlin sends button presses back as `media-key` events with the same action
//! strings, so `src/lib/native.ts` handles both platforms alike.

use std::sync::OnceLock;

use jni::objects::{GlobalRef, JClass, JString, JValue};
use jni::{JNIEnv, JavaVM};
use tauri::{AppHandle, Emitter};

static APP: OnceLock<AppHandle> = OnceLock::new();
/// Status bar and gesture bar heights in CSS px, as last reported by the activity.
static INSETS: std::sync::Mutex<(f32, f32)> = std::sync::Mutex::new((0.0, 0.0));

pub fn insets() -> (f32, f32) {
    *INSETS.lock().unwrap()
}

/// `MediaBridge.nativeInsets(top, bottom)`
#[unsafe(no_mangle)]
pub extern "system" fn Java_app_lumen_player_MediaBridge_nativeInsets(_env: JNIEnv, _class: JClass, top: f32, bottom: f32) {
    *INSETS.lock().unwrap() = (top, bottom);
    if let Some(app) = APP.get() {
        let _ = app.emit("insets", serde_json::json!({ "top": top, "bottom": bottom }));
    }
}
/// The JVM and the `MediaBridge` class, captured on the main thread: classes of the app cannot
/// be looked up by name from threads Rust started.
static BRIDGE: OnceLock<(JavaVM, GlobalRef)> = OnceLock::new();

pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
}

/// `MediaBridge.nativeInit()`
#[unsafe(no_mangle)]
pub extern "system" fn Java_app_lumen_player_MediaBridge_nativeInit(env: JNIEnv, class: JClass) {
    let (Ok(vm), Ok(class)) = (env.get_java_vm(), env.new_global_ref(class)) else { return };
    let _ = BRIDGE.set((vm, class));
}

/// Where media plays now (headphones' name), as last reported by Android.
static ROUTE: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

pub fn route_name() -> String {
    let r = ROUTE.lock().unwrap();
    if r.is_empty() { "Android".into() } else { r.clone() }
}

/// `MediaBridge.nativeRoute(name, kind)`: headphones or a speaker became the output.
#[unsafe(no_mangle)]
pub extern "system" fn Java_app_lumen_player_MediaBridge_nativeRoute(mut env: JNIEnv, _class: JClass, name: JString, kind: JString) {
    let (Ok(name), Ok(kind)) = (env.get_string(&name), env.get_string(&kind)) else { return };
    let (name, kind): (String, String) = (name.into(), kind.into());
    *ROUTE.lock().unwrap() = name.clone();
    if let Some(app) = APP.get() {
        let _ = app.emit("audio-route", serde_json::json!({ "name": name, "kind": kind }));
    }
}

/// `MediaBridge.nativeAction(action)`: a button on the lock screen, notification or headset.
#[unsafe(no_mangle)]
pub extern "system" fn Java_app_lumen_player_MediaBridge_nativeAction(mut env: JNIEnv, _class: JClass, action: JString) {
    let Ok(action) = env.get_string(&action) else { return };
    let action: String = action.into();
    if let Some(app) = APP.get() {
        let _ = app.emit("media-key", action);
    }
}

#[tauri::command]
pub fn media_update(info: serde_json::Value) {
    let Some((vm, class)) = BRIDGE.get() else { return };
    let Ok(mut env) = vm.attach_current_thread() else { return };
    let Ok(json) = env.new_string(info.to_string()) else { return };
    let class: &JClass = class.as_obj().into();
    let result = env.call_static_method(class, "update", "(Ljava/lang/String;)V", &[JValue::Object(&json)]);
    if result.is_err() {
        let _ = env.exception_clear();
    }
}

// ------------------------------------------------------------------ secrets

/// Run `f` with a JNI environment and the `MediaBridge` class.
fn with_bridge<T>(f: impl FnOnce(&mut JNIEnv, &JClass) -> jni::errors::Result<T>) -> Option<T> {
    let (vm, class) = BRIDGE.get()?;
    let mut env = vm.attach_current_thread().ok()?;
    let class: &JClass = class.as_obj().into();
    match f(&mut env, class) {
        Ok(v) => Some(v),
        Err(_) => {
            let _ = env.exception_clear();
            None
        }
    }
}

/// `MediaBridge.secretSet(name, value)`: encrypt with the Keystore and keep it.
pub fn secret_set(name: &str, value: &str) -> bool {
    with_bridge(|env, class| {
        let (name, value) = (env.new_string(name)?, env.new_string(value)?);
        env.call_static_method(class, "secretSet", "(Ljava/lang/String;Ljava/lang/String;)Z", &[JValue::Object(&name), JValue::Object(&value)])?
            .z()
    })
    .unwrap_or(false)
}

/// `MediaBridge.secretGet(name)`
pub fn secret_get(name: &str) -> Option<String> {
    with_bridge(|env, class| {
        let name = env.new_string(name)?;
        let value = env.call_static_method(class, "secretGet", "(Ljava/lang/String;)Ljava/lang/String;", &[JValue::Object(&name)])?.l()?;
        if value.is_null() {
            return Ok(None);
        }
        let value = JString::from(value);
        Ok(Some(env.get_string(&value)?.into()))
    })
    .flatten()
}

/// `MediaBridge.secretDelete(name)`
pub fn secret_delete(name: &str) {
    with_bridge(|env, class| {
        let name = env.new_string(name)?;
        env.call_static_method(class, "secretDelete", "(Ljava/lang/String;)V", &[JValue::Object(&name)]).map(drop)
    });
}

/// `MediaBridge.installApk(path)`: open a downloaded update in the system installer.
pub fn install_apk(path: &str) -> Result<(), String> {
    let answer = with_bridge(|env, class| {
        let path = env.new_string(path)?;
        let value = env.call_static_method(class, "installApk", "(Ljava/lang/String;)Ljava/lang/String;", &[JValue::Object(&path)])?.l()?;
        let value = JString::from(value);
        Ok(String::from(env.get_string(&value)?))
    })
    .ok_or_else(|| crate::i18n::tr("Android не ответил", "Android didn't respond").to_string())?;
    match answer.as_str() {
        "" => Ok(()),
        "permission" => Err(crate::i18n::tr(
            "разрешите SoSamb0 Music устанавливать приложения (экран настроек уже открыт) и нажмите «Обновить» ещё раз",
            "allow SoSamb0 Music to install apps (the settings screen is already open) and tap “Update” again",
        )
        .into()),
        other => Err(other.to_string()),
    }
}

// ------------------------------------------------------------------ bit-perfect USB

/// What `MediaBridge.bitPerfectOpen` set up.
pub struct BitPerfect {
    pub device_id: i32,
    pub name: String,
    /// "i16", "i24", "i32" or "f32"
    pub encoding: String,
}

/// Ask Android to pass this app's music to the USB DAC untouched at `rate`. Err says why not.
pub fn bit_perfect_open(rate: u32) -> Result<BitPerfect, String> {
    let json = with_bridge(|env, class| {
        let value = env.call_static_method(class, "bitPerfectOpen", "(I)Ljava/lang/String;", &[JValue::Int(rate as i32)])?.l()?;
        let value = JString::from(value);
        Ok(String::from(env.get_string(&value)?))
    })
    .ok_or_else(|| crate::i18n::tr("Android не ответил", "Android didn't respond").to_string())?;
    let v: serde_json::Value = serde_json::from_str(&json).map_err(|e| e.to_string())?;
    if let Some(error) = v.get("error").and_then(|e| e.as_str()) {
        return Err(error.to_string());
    }
    Ok(BitPerfect {
        device_id: v["deviceId"].as_i64().unwrap_or(0) as i32,
        name: v["name"].as_str().unwrap_or(crate::i18n::tr("USB-ЦАП", "USB DAC")).to_string(),
        encoding: v["encoding"].as_str().unwrap_or("").to_string(),
    })
}

/// The phone's volume, as a factor, for the player to apply itself. Bit-perfect output skips
/// Android's mixer, and with it the volume: Android leaves that to the DAC, and many DACs (USB-C
/// earphones like the Moondrop Chu2 DSP) have no volume control of their own, so they would play
/// at full scale whatever the volume buttons say. 1.0 when bit-perfect is off.
static SYSTEM_GAIN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0x3FF0_0000_0000_0000);

pub fn system_gain() -> f64 {
    f64::from_bits(SYSTEM_GAIN.load(std::sync::atomic::Ordering::Relaxed))
}

/// `MediaBridge.nativeSystemGain(gain)`: the volume buttons moved while bit-perfect is on.
#[unsafe(no_mangle)]
pub extern "system" fn Java_app_lumen_player_MediaBridge_nativeSystemGain(_env: JNIEnv, _class: JClass, gain: f64) {
    let gain = if gain.is_finite() { gain.clamp(0.0, 1.0) } else { 0.0 };
    SYSTEM_GAIN.store(gain.to_bits(), std::sync::atomic::Ordering::Relaxed);
}

/// `MediaBridge.bitPerfectClose()`
pub fn bit_perfect_close() {
    with_bridge(|env, class| env.call_static_method(class, "bitPerfectClose", "()V", &[]).map(drop));
}

/// `MediaBridge.setLanguage(lang)`: texts Android shows for the app (notification, widget, Auto).
pub fn set_language(lang: &str) {
    with_bridge(|env, class| {
        let lang = env.new_string(lang)?;
        env.call_static_method(class, "setLanguage", "(Ljava/lang/String;)V", &[JValue::Object(&lang)]).map(drop)
    });
}

// ------------------------------------------------------------------ Android Auto

/// The interface is up and can answer the car's questions about the library (`auto.ts`).
#[tauri::command]
pub fn auto_ready() {
    with_bridge(|env, class| env.call_static_method(class, "autoReady", "()V", &[]).map(drop));
}

/// The answer to a "browse:<request>:<id>" action: the items under that id.
#[tauri::command]
pub fn auto_items(request: i32, items: serde_json::Value) {
    with_bridge(|env, class| {
        let json = env.new_string(items.to_string())?;
        env.call_static_method(class, "autoItems", "(ILjava/lang/String;)V", &[JValue::Int(request), JValue::Object(&json)])
            .map(drop)
    });
}
