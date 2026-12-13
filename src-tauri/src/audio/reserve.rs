//! Taking a sound card away from the desktop's sound server, politely: the D-Bus "device
//! reservation" protocol (`org.freedesktop.ReserveDevice1`, the one JACK uses). PipeWire
//! (WirePlumber) and PulseAudio own the name `org.freedesktop.ReserveDevice1.Audio<card>` while
//! they use card `<card>`; asked to release it by someone with a higher priority, they close the
//! card and give up the name. Whoever holds the name has the card; dropping the `Reservation`
//! gives the name back and the sound server takes the card again.
//!
//! Spec: <https://git.0pointer.net/reserve.git/tree/reserve.txt>

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use dbus::blocking::stdintf::org_freedesktop_dbus::RequestNameReply;
use dbus::blocking::Connection;
use dbus::channel::MatchingReceiver;
use dbus::message::MatchRule;

const IFACE: &str = "org.freedesktop.ReserveDevice1";
/// Above the sound servers (WirePlumber asks with -20, PulseAudio with 0); JACK uses the maximum.
const PRIORITY: i32 = 100;

/// Why the card could not be reserved.
#[derive(Debug, PartialEq)]
pub enum ReserveError {
    /// The current owner refused to let go.
    Refused,
    /// No session bus or another D-Bus failure: try the card anyway.
    Unavailable(String),
}

/// Card `card` is ours while this lives.
pub struct Reservation {
    stop: Arc<AtomicBool>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Reservation {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

fn name(card: i32) -> String {
    format!("org.freedesktop.ReserveDevice1.Audio{card}")
}

fn path(card: i32) -> dbus::Path<'static> {
    dbus::Path::from(format!("/org/freedesktop/ReserveDevice1/Audio{card}"))
}

/// Reserve card `card` for `app` (shown to whoever asks the owner).
pub fn acquire(card: i32, app: &str) -> Result<Reservation, ReserveError> {
    let unavailable = |e: dbus::Error| ReserveError::Unavailable(e.message().unwrap_or("D-Bus").to_string());
    let conn = Connection::new_session().map_err(unavailable)?;
    let name = name(card);
    let mut reply = conn.request_name(name.as_str(), false, false, true).map_err(unavailable)?;
    if reply == RequestNameReply::Exists {
        // Someone (the sound server) has the card: ask them to let go.
        let owner = conn.with_proxy(name.as_str(), path(card), Duration::from_secs(5));
        let (released,): (bool,) = owner.method_call(IFACE, "RequestRelease", (PRIORITY,)).map_err(unavailable)?;
        if !released {
            return Err(ReserveError::Refused);
        }
        reply = conn.request_name(name.as_str(), false, true, true).map_err(unavailable)?;
    }
    if !matches!(reply, RequestNameReply::PrimaryOwner | RequestNameReply::AlreadyOwner) {
        return Err(ReserveError::Refused);
    }

    // Answer the protocol's questions while we hold the card: we never give it up on request
    // (the user turns exclusive mode off for that), and we say who we are.
    let mut cr = dbus_crossroads::Crossroads::new();
    let app = app.to_string();
    let iface = cr.register(IFACE, move |b| {
        b.method("RequestRelease", ("priority",), ("result",), |_, _, (_priority,): (i32,)| Ok((false,)));
        let app = app.clone();
        b.property("ApplicationName").get(move |_, _| Ok(app.clone()));
        b.property("ApplicationDeviceName").get(|_, _| Ok(String::new()));
        b.property("Priority").get(|_, _| Ok(PRIORITY));
    });
    cr.insert(path(card), &[iface], ());
    conn.start_receive(
        MatchRule::new_method_call(),
        Box::new(move |msg, conn| {
            let _ = cr.handle_message(msg, conn);
            true
        }),
    );

    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let thread = std::thread::Builder::new()
        .name("lumen-reserve".into())
        .spawn(move || {
            while !flag.load(Ordering::Acquire) {
                let _ = conn.process(Duration::from_millis(200));
            }
            let _ = conn.release_name(name.as_str());
        })
        .map_err(|e| ReserveError::Unavailable(e.to_string()))?;
    Ok(Reservation { stop, thread: Some(thread) })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A stand-in sound server owning card `card`; it lets go when asked if `release` is set.
    fn fake_server(card: i32, release: bool) -> (Arc<AtomicBool>, std::thread::JoinHandle<()>) {
        let conn = Connection::new_session().expect("session bus");
        let reply = conn.request_name(name(card).as_str(), true, false, true).unwrap();
        assert_eq!(reply, RequestNameReply::PrimaryOwner);
        let released = Arc::new(AtomicBool::new(false));
        let flag = released.clone();
        let mut cr = dbus_crossroads::Crossroads::new();
        let iface = cr.register(IFACE, move |b| {
            let flag = flag.clone();
            b.method("RequestRelease", ("priority",), ("result",), move |_, _, (priority,): (i32,)| {
                let yes = release && priority > -20;
                flag.store(yes, Ordering::Release);
                Ok((yes,))
            });
        });
        cr.insert(path(card), &[iface], ());
        conn.start_receive(
            MatchRule::new_method_call(),
            Box::new(move |msg, conn| {
                let _ = cr.handle_message(msg, conn);
                true
            }),
        );
        let done = released.clone();
        let thread = std::thread::spawn(move || {
            for _ in 0..50 {
                let _ = conn.process(Duration::from_millis(100));
                if done.load(Ordering::Acquire) {
                    // As WirePlumber does: close the card, then give up the name.
                    let _ = conn.release_name(name(card).as_str());
                    break;
                }
            }
        });
        (released, thread)
    }

    fn owner(card: i32) -> Option<String> {
        let conn = Connection::new_session().ok()?;
        let proxy = conn.with_proxy("org.freedesktop.DBus", "/org/freedesktop/DBus", Duration::from_secs(2));
        let (who,): (String,) = proxy.method_call("org.freedesktop.DBus", "GetNameOwner", (name(card),)).ok()?;
        Some(who)
    }

    /// Needs a session bus (any desktop, WSL): `cargo test --lib -- --ignored reserve`.
    #[test]
    #[ignore]
    fn reserve_takes_the_card_from_the_sound_server_and_gives_it_back() {
        let card = 97;
        let (released, server) = fake_server(card, true);
        let reservation = acquire(card, "SoSamb0 Music").expect("reserved");
        assert!(released.load(Ordering::Acquire), "the server was asked to let go");
        server.join().unwrap();
        assert!(owner(card).is_some(), "we hold the name");
        drop(reservation);
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(owner(card), None, "the name is free again for the sound server");
    }

    #[test]
    #[ignore]
    fn reserve_refused_when_the_owner_keeps_the_card() {
        let card = 98;
        let (_, server) = fake_server(card, false);
        assert_eq!(acquire(card, "SoSamb0 Music").err(), Some(ReserveError::Refused));
        drop(server);
    }

    #[test]
    #[ignore]
    fn reserve_free_card_directly() {
        let card = 99;
        let reservation = acquire(card, "SoSamb0 Music").expect("reserved");
        assert!(owner(card).is_some());
        drop(reservation);
    }
}
