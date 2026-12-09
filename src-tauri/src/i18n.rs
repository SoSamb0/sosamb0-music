//! The interface language for the few texts made on this side: the tray menu, taskbar buttons,
//! error messages and, on Android, the notification and Android Auto (`Lang.kt`).
//! The interface reports it with `set_language` (`src/lib/i18n.svelte.ts`); Russian until then.

use std::sync::atomic::{AtomicBool, Ordering};

static ENGLISH: AtomicBool = AtomicBool::new(false);

/// The text in the current language.
pub fn tr(ru: &'static str, en: &'static str) -> &'static str {
    if ENGLISH.load(Ordering::Relaxed) { en } else { ru }
}

#[tauri::command]
pub fn set_language(app: tauri::AppHandle, lang: String) {
    ENGLISH.store(lang == "en", Ordering::Relaxed);
    #[cfg(desktop)]
    crate::media::retitle_tray(&app);
    #[cfg(target_os = "android")]
    {
        let _ = &app;
        crate::android_media::set_language(&lang);
    }
}
