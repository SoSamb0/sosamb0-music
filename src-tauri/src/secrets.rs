//! Small secrets kept by the operating system rather than in the app's own storage: the server
//! password used to read the play history from Navidrome.
//!
//! - Windows: the Credential Manager (generic credentials of the signed-in user).
//! - Linux: the desktop keyring through the Secret Service (GNOME Keyring, KWallet). Without one
//!   (minimal desktops) saving fails with a message and reading finds nothing.
//! - Android: encrypted with a key that never leaves the Android Keystore (`MediaBridge.kt`).

#[cfg(windows)]
mod imp {
    use windows::core::{HSTRING, PWSTR};
    use windows::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    };

    fn target(name: &str) -> HSTRING {
        HSTRING::from(format!("SoSamb0 Music/{name}"))
    }

    pub fn set(name: &str, value: &str) -> Result<(), String> {
        let target = target(name);
        let mut blob = value.as_bytes().to_vec();
        let mut user: Vec<u16> = "SoSamb0 Music\0".encode_utf16().collect();
        let cred = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: PWSTR(target.as_ptr() as *mut u16),
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_mut_ptr(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            UserName: PWSTR(user.as_mut_ptr()),
            ..Default::default()
        };
        unsafe { CredWriteW(&cred, 0) }.map_err(|e| e.message())
    }

    pub fn get(name: &str) -> Option<String> {
        let mut cred: *mut CREDENTIALW = std::ptr::null_mut();
        unsafe {
            CredReadW(&target(name), CRED_TYPE_GENERIC, None, &mut cred).ok()?;
            let c = &*cred;
            let bytes = std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize);
            let value = String::from_utf8(bytes.to_vec()).ok();
            CredFree(cred as *const _);
            value
        }
    }

    pub fn delete(name: &str) {
        let _ = unsafe { CredDeleteW(&target(name), CRED_TYPE_GENERIC, None) };
    }
}

#[cfg(target_os = "linux")]
mod imp {
    const SERVICE: &str = "SoSamb0 Music";

    fn entry(name: &str) -> Result<keyring::Entry, keyring::Error> {
        keyring::Entry::new(SERVICE, name)
    }

    pub fn set(name: &str, value: &str) -> Result<(), String> {
        entry(name).and_then(|e| e.set_password(value)).map_err(|e| {
            format!(
                "{}: {e}",
                crate::i18n::tr("Связка ключей системы не сохранила пароль", "The system keyring didn't save the password")
            )
        })
    }

    pub fn get(name: &str) -> Option<String> {
        entry(name).ok()?.get_password().ok()
    }

    pub fn delete(name: &str) {
        if let Ok(e) = entry(name) {
            let _ = e.delete_credential();
        }
    }
}

#[cfg(target_os = "android")]
mod imp {
    pub fn set(name: &str, value: &str) -> Result<(), String> {
        if crate::android_media::secret_set(name, value) {
            Ok(())
        } else {
            Err(crate::i18n::tr("Android не дал сохранить пароль", "Android didn't allow saving the password").into())
        }
    }

    pub fn get(name: &str) -> Option<String> {
        crate::android_media::secret_get(name)
    }

    pub fn delete(name: &str) {
        crate::android_media::secret_delete(name);
    }
}

// Async: a locked keyring may ask the user to unlock it, which must not hold up the interface.
#[tauri::command(async)]
pub fn secret_set(name: String, value: String) -> Result<(), String> {
    imp::set(&name, &value)
}

// Async: a locked keyring may ask the user to unlock it, which must not hold up the interface.
#[tauri::command(async)]
pub fn secret_get(name: String) -> Option<String> {
    imp::get(&name)
}

// Async: a locked keyring may ask the user to unlock it, which must not hold up the interface.
#[tauri::command(async)]
pub fn secret_delete(name: String) {
    imp::delete(&name)
}

#[cfg(all(test, target_os = "linux"))]
mod linux_tests {
    /// With no session bus there is no keyring: saving says why, reading finds nothing.
    #[test]
    fn missing_keyring_is_not_fatal() {
        // SAFETY: no other test reads or writes this variable.
        unsafe { std::env::set_var("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nonexistent/lumen-test-bus") };
        let err = super::imp::set("test-no-keyring", "x").unwrap_err();
        assert!(err.contains("Связка ключей") || err.contains("keyring"), "{err}");
        assert_eq!(super::imp::get("test-no-keyring"), None);
        super::imp::delete("test-no-keyring");
    }

    /// Needs a running, unlocked keyring:
    /// `dbus-run-session -- sh -c 'echo x | gnome-keyring-daemon --unlock; cargo test --lib -- --ignored round_trip'`
    #[test]
    #[ignore]
    fn round_trip_in_keyring() {
        let name = "test-secret";
        super::imp::set(name, "пароль 123").unwrap();
        assert_eq!(super::imp::get(name).as_deref(), Some("пароль 123"));
        super::imp::delete(name);
        assert_eq!(super::imp::get(name), None);
    }
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn stores_reads_and_forgets_a_secret() {
        let name = "test-secret";
        super::imp::set(name, "пароль 123").unwrap();
        assert_eq!(super::imp::get(name).as_deref(), Some("пароль 123"));
        super::imp::delete(name);
        assert_eq!(super::imp::get(name), None);
    }
}
