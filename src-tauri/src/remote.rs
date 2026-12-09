//! Remote control from a phone on the same network.
//!
//! The computer (when "Управление с телефона" is on) answers a UDP broadcast so phones can find it,
//! and serves a tiny HTTP API: pairing with a 4-digit code shown on the computer's screen, the
//! current playback state, and commands. Commands go to the interface exactly like media keys;
//! the interface pushes its state here (`set_state`). The phone side only uses `discover`.

use serde::Serialize;
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const HTTP_PORT: u16 = 47800;
pub const DISCOVERY_PORT: u16 = 47801;
const HELLO: &[u8] = b"SOSAMB0_DISCOVER";
const PAIR_TTL: Duration = Duration::from_secs(120);
const PAIR_ATTEMPTS: u32 = 5;

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum RemoteEvent {
    /// A phone asks to pair: show this code on screen.
    Pair { code: String, device: String },
    /// Pairing finished (the interface stores the token) or was abandoned (`token` empty).
    Paired { device: String, token: String },
    /// A command from a paired phone: "toggle", "next", "seek:42.5", "volume:0.8", …
    Command { action: String },
}

struct Pending {
    code: String,
    device: String,
    since: Instant,
    attempts: u32,
}

struct Inner {
    enabled: AtomicBool,
    tokens: Mutex<Vec<String>>,
    pending: Mutex<Option<Pending>>,
    state: Mutex<Value>,
    name: String,
    emit: Box<dyn Fn(RemoteEvent) + Send + Sync>,
}

#[derive(Clone)]
pub struct Remote {
    inner: Arc<Inner>,
    started: Arc<AtomicBool>,
    http_port: u16,
    discovery_port: u16,
}

fn computer_name() -> String {
    std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_else(|_| crate::i18n::tr("Компьютер", "Computer").into())
}

fn random_hex(bytes: usize) -> String {
    let mut out = String::new();
    // Good enough for a LAN pairing token: time, address entropy and the std hasher's random keys.
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    while out.len() < bytes * 2 {
        let mut h = RandomState::new().build_hasher();
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos());
        h.write_usize(&out as *const _ as usize);
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out.truncate(bytes * 2);
    out
}

impl Remote {
    pub fn new(emit: impl Fn(RemoteEvent) + Send + Sync + 'static) -> Remote {
        Remote::with_ports(HTTP_PORT, DISCOVERY_PORT, emit)
    }

    pub fn with_ports(http_port: u16, discovery_port: u16, emit: impl Fn(RemoteEvent) + Send + Sync + 'static) -> Remote {
        Remote {
            inner: Arc::new(Inner {
                enabled: AtomicBool::new(false),
                tokens: Mutex::new(Vec::new()),
                pending: Mutex::new(None),
                state: Mutex::new(json!({})),
                name: computer_name(),
                emit: Box::new(emit),
            }),
            started: Arc::new(AtomicBool::new(false)),
            http_port,
            discovery_port,
        }
    }

    /// Turn the server on or off, with the tokens of phones paired earlier.
    pub fn configure(&self, enabled: bool, tokens: Vec<String>) -> Result<(), String> {
        *self.inner.tokens.lock().unwrap() = tokens;
        self.inner.enabled.store(enabled, Ordering::Relaxed);
        if enabled && !self.started.swap(true, Ordering::AcqRel) {
            if let Err(e) = self.start() {
                self.started.store(false, Ordering::Release);
                return Err(e);
            }
        }
        Ok(())
    }

    pub fn set_state(&self, state: Value) {
        *self.inner.state.lock().unwrap() = state;
    }

    fn start(&self) -> Result<(), String> {
        let (http_port, discovery_port) = (self.http_port, self.discovery_port);
        let listener = TcpListener::bind(("0.0.0.0", http_port)).map_err(|e| format!("{} {http_port}: {e}", crate::i18n::tr("занят порт", "port in use")))?;
        let inner = self.inner.clone();
        std::thread::Builder::new()
            .name("remote-http".into())
            .spawn(move || {
                for stream in listener.incoming().flatten() {
                    if !inner.enabled.load(Ordering::Relaxed) {
                        continue;
                    }
                    let inner = inner.clone();
                    let _ = std::thread::Builder::new().name("remote-conn".into()).spawn(move || {
                        let _ = handle(&inner, stream);
                    });
                }
            })
            .map_err(|e| e.to_string())?;

        let udp = UdpSocket::bind(("0.0.0.0", discovery_port)).map_err(|e| format!("{} {discovery_port}: {e}", crate::i18n::tr("занят порт", "port in use")))?;
        let inner = self.inner.clone();
        std::thread::Builder::new()
            .name("remote-discovery".into())
            .spawn(move || {
                let mut buf = [0u8; 64];
                while let Ok((n, from)) = udp.recv_from(&mut buf) {
                    if inner.enabled.load(Ordering::Relaxed) && &buf[..n] == HELLO {
                        let reply = format!("SOSAMB0 {http_port} {}", inner.name);
                        let _ = udp.send_to(reply.as_bytes(), from);
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(())
    }
}

struct Request {
    method: String,
    path: String,
    token: Option<String>,
    body: Value,
}

fn read_request(stream: &mut TcpStream) -> Option<Request> {
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_string();
    let path = parts.next()?.split('?').next()?.to_string();
    let mut length = 0usize;
    let mut token = None;
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h).ok()? == 0 || h == "\r\n" || h == "\n" {
            break;
        }
        let (k, v) = h.split_once(':')?;
        let v = v.trim();
        match k.trim().to_ascii_lowercase().as_str() {
            "content-length" => length = v.parse().unwrap_or(0).min(16 * 1024),
            "authorization" => token = v.strip_prefix("Bearer ").map(str::to_string),
            _ => {}
        }
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).ok()?;
    let body = serde_json::from_slice(&body).unwrap_or(Value::Null);
    Some(Request { method, path, token, body })
}

fn respond(stream: &mut TcpStream, status: &str, body: &Value) -> std::io::Result<()> {
    let text = body.to_string();
    write!(
        stream,
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Authorization, Content-Type\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nConnection: close\r\n\r\n{text}",
        text.len()
    )
}

fn handle(inner: &Inner, mut stream: TcpStream) -> std::io::Result<()> {
    let Some(req) = read_request(&mut stream) else { return Ok(()) };
    if req.method == "OPTIONS" {
        return respond(&mut stream, "204 No Content", &Value::Null);
    }
    let authorised = req.token.as_ref().is_some_and(|t| inner.tokens.lock().unwrap().iter().any(|x| x == t));
    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/hello") => respond(&mut stream, "200 OK", &json!({ "app": "SoSamb0 Music", "name": inner.name })),
        ("POST", "/pair/start") => {
            let device = req.body["device"].as_str().unwrap_or(crate::i18n::tr("Телефон", "Phone")).chars().take(40).collect::<String>();
            let code = format!("{:04}", u64::from_str_radix(&random_hex(4), 16).unwrap_or(0) % 10_000);
            *inner.pending.lock().unwrap() = Some(Pending { code: code.clone(), device: device.clone(), since: Instant::now(), attempts: 0 });
            (inner.emit)(RemoteEvent::Pair { code, device });
            respond(&mut stream, "200 OK", &json!({ "ok": true, "name": inner.name }))
        }
        ("POST", "/pair/finish") => {
            let given = req.body["code"].as_str().unwrap_or("").trim().to_string();
            let mut pending = inner.pending.lock().unwrap();
            let Some(p) = pending.as_mut() else {
                return respond(&mut stream, "409 Conflict", &json!({ "error": crate::i18n::tr("Сначала начните подключение", "Start connecting first") }));
            };
            if p.since.elapsed() > PAIR_TTL || p.attempts >= PAIR_ATTEMPTS {
                let device = p.device.clone();
                *pending = None;
                (inner.emit)(RemoteEvent::Paired { device, token: String::new() });
                return respond(&mut stream, "410 Gone", &json!({ "error": crate::i18n::tr("Код устарел, начните заново", "The code expired, start again") }));
            }
            if given != p.code {
                p.attempts += 1;
                return respond(&mut stream, "403 Forbidden", &json!({ "error": crate::i18n::tr("Неверный код", "Wrong code") }));
            }
            let token = random_hex(16);
            let device = p.device.clone();
            *pending = None;
            inner.tokens.lock().unwrap().push(token.clone());
            (inner.emit)(RemoteEvent::Paired { device, token: token.clone() });
            respond(&mut stream, "200 OK", &json!({ "token": token, "name": inner.name }))
        }
        ("GET", "/state") if authorised => {
            let state = inner.state.lock().unwrap().clone();
            respond(&mut stream, "200 OK", &state)
        }
        ("POST", "/cmd") if authorised => {
            let action = req.body["action"].as_str().unwrap_or("").chars().take(64).collect::<String>();
            if !action.is_empty() {
                (inner.emit)(RemoteEvent::Command { action });
            }
            respond(&mut stream, "200 OK", &json!({ "ok": true }))
        }
        ("GET", "/state") | ("POST", "/cmd") => respond(&mut stream, "401 Unauthorized", &json!({ "error": crate::i18n::tr("Устройство не подключено", "Device not connected") })),
        _ => respond(&mut stream, "404 Not Found", &json!({ "error": "not found" })),
    }
}

#[derive(Serialize)]
pub struct Found {
    pub host: String,
    pub port: u16,
    pub name: String,
}

/// Look for computers running SoSamb0 Music with remote control on, on the local network.
pub fn discover(wait: Duration) -> Vec<Found> {
    discover_on(DISCOVERY_PORT, wait)
}

fn discover_on(discovery_port: u16, wait: Duration) -> Vec<Found> {
    let Ok(sock) = UdpSocket::bind(("0.0.0.0", 0)) else { return vec![] };
    let _ = sock.set_broadcast(true);
    let _ = sock.set_read_timeout(Some(Duration::from_millis(200)));
    let _ = sock.send_to(HELLO, ("255.255.255.255", discovery_port));
    let mut found: Vec<Found> = Vec::new();
    let until = Instant::now() + wait;
    let mut buf = [0u8; 256];
    while Instant::now() < until {
        if let Ok((n, from)) = sock.recv_from(&mut buf) {
            let text = String::from_utf8_lossy(&buf[..n]);
            let mut parts = text.splitn(3, ' ');
            if parts.next() != Some("SOSAMB0") {
                continue;
            }
            let port = parts.next().and_then(|p| p.parse().ok()).unwrap_or(HTTP_PORT);
            let name = parts.next().unwrap_or(crate::i18n::tr("Компьютер", "Computer")).to_string();
            let host = match from {
                SocketAddr::V4(a) => a.ip().to_string(),
                SocketAddr::V6(a) => a.ip().to_string(),
            };
            if !found.iter().any(|f| f.host == host) {
                found.push(Found { host, port, name });
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    // Not the real ports: a player on this computer may be serving on those.
    const TEST_HTTP: u16 = 47900;
    const TEST_DISCOVERY: u16 = 47901;

    fn call(method: &str, path: &str, token: Option<&str>, body: Value) -> (u16, Value) {
        let mut s = TcpStream::connect(("127.0.0.1", TEST_HTTP)).unwrap();
        let text = body.to_string();
        let auth = token.map(|t| format!("Authorization: Bearer {t}\r\n")).unwrap_or_default();
        write!(s, "{method} {path} HTTP/1.1\r\nHost: x\r\n{auth}Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{text}", text.len()).unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        let status = out[9..12].parse().unwrap();
        let body = out.split("\r\n\r\n").nth(1).unwrap_or("");
        (status, serde_json::from_str(body).unwrap_or(Value::Null))
    }

    #[test]
    fn pairs_with_the_code_then_takes_commands() {
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let remote = Remote::with_ports(TEST_HTTP, TEST_DISCOVERY, move |e| {
            let _ = tx.lock().unwrap().send(e);
        });
        remote.configure(true, vec![]).unwrap();
        remote.set_state(json!({ "title": "Song" }));

        assert_eq!(call("GET", "/state", None, Value::Null).0, 401);
        // The phone's WebView asks before a POST with JSON and a token (CORS preflight).
        let mut s = TcpStream::connect(("127.0.0.1", TEST_HTTP)).unwrap();
        write!(s, "OPTIONS /cmd HTTP/1.1
Host: x
Origin: http://tauri.localhost
Access-Control-Request-Method: POST

").unwrap();
        let mut head = String::new();
        s.read_to_string(&mut head).unwrap();
        assert!(head.starts_with("HTTP/1.1 204") && head.contains("Access-Control-Allow-Headers: Authorization, Content-Type"), "{head}");
        assert_eq!(call("POST", "/pair/start", None, json!({ "device": "Pixel" })).0, 200);
        let code = match rx.recv_timeout(Duration::from_secs(2)).unwrap() {
            RemoteEvent::Pair { code, device } => {
                assert_eq!(device, "Pixel");
                code
            }
            _ => panic!("expected a pairing code"),
        };
        let wrong = if code == "0000" { "1111" } else { "0000" };
        assert_eq!(call("POST", "/pair/finish", None, json!({ "code": wrong })).0, 403);
        let (status, body) = call("POST", "/pair/finish", None, json!({ "code": code }));
        assert_eq!(status, 200);
        let token = body["token"].as_str().unwrap().to_string();
        assert!(matches!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), RemoteEvent::Paired { .. }));

        let (status, state) = call("GET", "/state", Some(&token), Value::Null);
        assert_eq!((status, state["title"].as_str()), (200, Some("Song")));
        assert_eq!(call("POST", "/cmd", Some(&token), json!({ "action": "next" })).0, 200);
        assert!(matches!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), RemoteEvent::Command { action } if action == "next"));

        // Discovery on the same machine.
        let found = discover_on(TEST_DISCOVERY, Duration::from_millis(600));
        assert!(found.iter().any(|f| f.port == TEST_HTTP), "not discovered");
    }
}
