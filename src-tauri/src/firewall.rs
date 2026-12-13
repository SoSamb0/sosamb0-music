//! The phone remote needs two ports open on this computer (`remote::HTTP_PORT` over TCP and
//! `remote::DISCOVERY_PORT` over UDP). Windows asks the user by itself; on Linux a firewall that
//! is on (firewalld on Fedora and openSUSE, ufw on Ubuntu and Mint when turned on) silently drops
//! the phone's packets. This finds such a firewall and opens the two ports, with the system's own
//! administrator prompt (`pkexec`).

use serde::Serialize;

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Firewall {
    /// "firewalld", "ufw" or "none".
    pub kind: &'static str,
    /// `Some(true)`: the ports are closed; `Some(false)`: open; `None`: can't tell without root.
    pub blocked: Option<bool>,
}

/// Does firewalld's `--list-ports` output ("1025-65535/tcp 8080/udp") let `port`/`proto` in?
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn ports_cover(list: &str, port: u16, proto: &str) -> bool {
    list.split_whitespace().any(|entry| {
        let Some((range, p)) = entry.split_once('/') else { return false };
        if p != proto {
            return false;
        }
        let (lo, hi) = range.split_once('-').unwrap_or((range, range));
        matches!((lo.parse::<u16>(), hi.parse::<u16>()), (Ok(lo), Ok(hi)) if lo <= port && port <= hi)
    })
}

/// Is ufw turned on, from its world-readable config?
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn ufw_enabled(conf: &str) -> bool {
    conf.lines().any(|l| {
        let l = l.trim();
        !l.starts_with('#') && l.replace(' ', "").eq_ignore_ascii_case("ENABLED=yes")
    })
}

#[cfg(target_os = "linux")]
mod imp {
    use super::*;
    use crate::i18n::tr;
    use crate::remote::{DISCOVERY_PORT, HTTP_PORT};
    use std::process::{Command, Output};

    /// A system program, without the AppImage's own libraries in its way.
    fn system(program: &str) -> Command {
        let mut c = Command::new(program);
        for var in ["LD_LIBRARY_PATH", "PYTHONHOME", "PYTHONPATH", "GI_TYPELIB_PATH", "GIO_MODULE_DIR", "GDK_PIXBUF_MODULE_FILE", "GSETTINGS_SCHEMA_DIR"] {
            c.env_remove(var);
        }
        c
    }

    fn run(program: &str, args: &[&str]) -> Option<Output> {
        system(program).args(args).output().ok()
    }

    fn firewalld_running() -> bool {
        run("firewall-cmd", &["--state"]).is_some_and(|o| o.status.success())
    }

    pub fn check() -> Firewall {
        if firewalld_running() {
            let blocked = run("firewall-cmd", &["--list-ports"]).filter(|o| o.status.success()).map(|o| {
                let list = String::from_utf8_lossy(&o.stdout);
                !(ports_cover(&list, HTTP_PORT, "tcp") && ports_cover(&list, DISCOVERY_PORT, "udp"))
            });
            return Firewall { kind: "firewalld", blocked };
        }
        if std::fs::read_to_string("/etc/ufw/ufw.conf").is_ok_and(|c| ufw_enabled(&c)) {
            return Firewall { kind: "ufw", blocked: None };
        }
        Firewall { kind: "none", blocked: Some(false) }
    }

    pub fn open() -> Result<(), String> {
        let (tcp, udp) = (format!("{HTTP_PORT}/tcp"), format!("{DISCOVERY_PORT}/udp"));
        let script = match check().kind {
            // Saved for after a restart, and applied now.
            "firewalld" => format!("firewall-cmd --permanent --add-port={tcp} --add-port={udp} && firewall-cmd --add-port={tcp} --add-port={udp}"),
            "ufw" => format!("ufw allow {tcp} && ufw allow {udp}"),
            _ => return Ok(()),
        };
        let out = system("pkexec")
            .args(["/bin/sh", "-c", &script])
            .output()
            .map_err(|e| format!("pkexec: {e}"))?;
        match out.status.code() {
            Some(0) => Ok(()),
            // pkexec: 126 = the user closed the prompt, 127 = not authorised or no prompt available.
            Some(126) | Some(127) => Err(tr("доступ администратора не получен", "administrator access was not given").into()),
            _ => Err(String::from_utf8_lossy(&out.stderr).trim().to_string()),
        }
    }
}

#[cfg(not(target_os = "linux"))]
mod imp {
    use super::*;

    pub fn check() -> Firewall {
        Firewall { kind: "none", blocked: Some(false) }
    }

    pub fn open() -> Result<(), String> {
        Ok(())
    }
}

pub use imp::{check, open};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn port_lists_are_read_like_firewalld_writes_them() {
        // Fedora Workstation's default zone.
        let fedora = "1025-65535/udp 1025-65535/tcp";
        assert!(ports_cover(fedora, 47800, "tcp"));
        assert!(ports_cover(fedora, 47801, "udp"));
        assert!(!ports_cover("47800/udp 47801/tcp", 47800, "tcp"));
        assert!(ports_cover("22/tcp 47800/tcp 47801/udp", 47800, "tcp"));
        assert!(!ports_cover("", 47800, "tcp"));
        assert!(!ports_cover("junk 47800 /tcp", 47800, "tcp"));
    }

    #[test]
    fn ufw_config_switch() {
        assert!(ufw_enabled("# comment\nENABLED=yes\nLOGLEVEL=low\n"));
        assert!(!ufw_enabled("ENABLED=no\n"));
        assert!(!ufw_enabled("#ENABLED=yes\n"));
    }
}
