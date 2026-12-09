//! Playing on network speakers and TVs (UPnP / DLNA media renderers). The renderer fetches the track
//! from the music server itself; the app only tells it what to play and polls where it is.
//!
//! Discovery: SSDP M-SEARCH for AVTransport services, then each device's description XML for its
//! name and control URLs. Control: SOAP actions on AVTransport and RenderingControl.

use serde::Serialize;
use std::collections::HashMap;
use std::net::UdpSocket;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Clone, Debug, Serialize)]
pub struct Renderer {
    pub id: String,
    pub name: String,
    #[serde(skip)]
    av_control: String,
    #[serde(skip)]
    rc_control: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Status {
    /// "PLAYING", "PAUSED_PLAYBACK", "STOPPED", "TRANSITIONING", "NO_MEDIA_PRESENT".
    pub state: String,
    pub position: f64,
    pub duration: f64,
}

#[derive(Default)]
pub struct Cast {
    renderers: Mutex<HashMap<String, Renderer>>,
}

const AVT: &str = "urn:schemas-upnp-org:service:AVTransport:1";
const RC: &str = "urn:schemas-upnp-org:service:RenderingControl:1";

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(4)))
        .timeout_recv_response(Some(Duration::from_secs(6)))
        .http_status_as_error(false)
        .user_agent("SoSamb0-Music UPnP/1.0")
        .build()
        .into()
}

/// The text of the first `<name>` element (any namespace prefix, any attributes).
fn tag<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    let mut from = 0;
    while let Some(i) = xml[from..].find('<') {
        let start = from + i + 1;
        let rest = &xml[start..];
        let end = rest.find(|c: char| c == '>' || c == '/' || c.is_whitespace()).unwrap_or(rest.len());
        let full = &rest[..end];
        if !full.is_empty() && full.rsplit(':').next() == Some(name) {
            let gt = rest.find('>')?;
            if rest[..gt].ends_with('/') {
                return Some("");
            }
            let content = start + gt + 1;
            let len = xml[content..].find(&format!("</{full}>"))?;
            return Some(xml[content..content + len].trim());
        }
        from = start;
    }
    None
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

fn xml_unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

/// Resolve a control URL from a device description against the description's own address.
fn absolute(base: &str, path: &str) -> String {
    if path.starts_with("http://") || path.starts_with("https://") {
        return path.to_string();
    }
    let origin = base.splitn(4, '/').take(3).collect::<Vec<_>>().join("/");
    if path.starts_with('/') {
        format!("{origin}{path}")
    } else {
        format!("{origin}/{path}")
    }
}

/// Parse a device description: its name and the control URLs of the services we need.
fn parse_description(location: &str, xml: &str) -> Option<Renderer> {
    let base = tag(xml, "URLBase").map(str::to_string).unwrap_or_else(|| location.to_string());
    let name = xml_unescape(tag(xml, "friendlyName").unwrap_or(crate::i18n::tr("Устройство в сети", "Network device")));
    let udn = tag(xml, "UDN").unwrap_or(location).to_string();
    let mut av = None;
    let mut rc = None;
    for block in xml.split("<service>").skip(1) {
        let end = block.find("</service>").unwrap_or(block.len());
        let svc = &block[..end];
        let kind = tag(svc, "serviceType").unwrap_or("");
        let control = tag(svc, "controlURL").map(|c| absolute(&base, c));
        if kind.contains("AVTransport") {
            av = control;
        } else if kind.contains("RenderingControl") {
            rc = control;
        }
    }
    Some(Renderer { id: udn, name, av_control: av?, rc_control: rc })
}

fn soap(control: &str, service: &str, action: &str, args: &[(&str, String)]) -> Result<String, String> {
    let body: String = args.iter().map(|(k, v)| format!("<{k}>{}</{k}>", xml_escape(v))).collect();
    let envelope = format!(
        r#"<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:{action} xmlns:u="{service}">{body}</u:{action}></s:Body></s:Envelope>"#
    );
    let mut resp = agent()
        .post(control)
        .header("Content-Type", "text/xml; charset=\"utf-8\"")
        .header("SOAPACTION", &format!("\"{service}#{action}\""))
        .send(envelope.as_bytes())
        .map_err(|e| format!("{}: {e}", crate::i18n::tr("устройство не отвечает", "the device isn't responding")))?;
    let status = resp.status().as_u16();
    let text = resp.body_mut().read_to_string().unwrap_or_default();
    if status >= 400 {
        let reason = tag(&text, "errorDescription").map(str::to_string).unwrap_or_else(|| format!("{} {status}", crate::i18n::tr("ошибка", "error")));
        return Err(format!("{action}: {reason}"));
    }
    Ok(text)
}

fn hms(secs: f64) -> String {
    let s = secs.max(0.0) as u64;
    format!("{}:{:02}:{:02}", s / 3600, (s / 60) % 60, s % 60)
}

fn parse_hms(t: &str) -> f64 {
    let mut total = 0.0;
    for part in t.split(':') {
        total = total * 60.0 + part.parse::<f64>().unwrap_or(0.0);
    }
    total
}

/// DIDL-Lite metadata, so the device can show the title, artist and cover.
fn didl(url: &str, mime: &str, title: &str, artist: &str, album: &str, cover: &str, duration: f64) -> String {
    let art = if cover.is_empty() { String::new() } else { format!("<upnp:albumArtURI>{}</upnp:albumArtURI>", xml_escape(cover)) };
    format!(
        r#"<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"><item id="0" parentID="-1" restricted="1"><dc:title>{}</dc:title><dc:creator>{}</dc:creator><upnp:artist>{}</upnp:artist><upnp:album>{}</upnp:album>{art}<upnp:class>object.item.audioItem.musicTrack</upnp:class><res protocolInfo="http-get:*:{mime}:*" duration="{}">{}</res></item></DIDL-Lite>"#,
        xml_escape(title),
        xml_escape(artist),
        xml_escape(artist),
        xml_escape(album),
        hms(duration),
        xml_escape(url)
    )
}

impl Cast {
    /// Look for renderers on the network for `wait`.
    pub fn discover(&self, wait: Duration) -> Vec<Renderer> {
        let mut locations: Vec<String> = Vec::new();
        if let Ok(sock) = UdpSocket::bind(("0.0.0.0", 0)) {
            let _ = sock.set_read_timeout(Some(Duration::from_millis(250)));
            for target in [AVT, "urn:schemas-upnp-org:device:MediaRenderer:1"] {
                let msg = format!("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: {target}\r\n\r\n");
                let _ = sock.send_to(msg.as_bytes(), ("239.255.255.250", 1900));
            }
            let until = Instant::now() + wait;
            let mut buf = [0u8; 2048];
            while Instant::now() < until {
                if let Ok((n, _)) = sock.recv_from(&mut buf) {
                    let text = String::from_utf8_lossy(&buf[..n]);
                    for line in text.lines() {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.trim().eq_ignore_ascii_case("location") {
                                let v = v.trim().to_string();
                                if !locations.contains(&v) {
                                    locations.push(v);
                                }
                            }
                        }
                    }
                }
            }
        }
        let found: Vec<Renderer> = std::thread::scope(|scope| {
            let jobs: Vec<_> = locations
                .iter()
                .map(|loc| {
                    scope.spawn(move || {
                        let mut resp = agent().get(loc).call().ok()?;
                        let xml = resp.body_mut().read_to_string().ok()?;
                        parse_description(loc, &xml)
                    })
                })
                .collect();
            jobs.into_iter().filter_map(|j| j.join().ok().flatten()).collect()
        });
        let mut map = self.renderers.lock().unwrap();
        let mut out = Vec::new();
        for r in found {
            if !out.iter().any(|x: &Renderer| x.id == r.id) {
                map.insert(r.id.clone(), r.clone());
                out.push(r);
            }
        }
        out
    }

    fn get(&self, id: &str) -> Result<Renderer, String> {
        self.renderers.lock().unwrap().get(id).cloned().ok_or_else(|| crate::i18n::tr("устройство не найдено, обновите список", "device not found, refresh the list").into())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn play(&self, id: &str, url: &str, mime: &str, title: &str, artist: &str, album: &str, cover: &str, duration: f64) -> Result<(), String> {
        let r = self.get(id)?;
        let meta = didl(url, mime, title, artist, album, cover, duration);
        // Some devices refuse a new URI while playing.
        let _ = soap(&r.av_control, AVT, "Stop", &[("InstanceID", "0".into())]);
        soap(&r.av_control, AVT, "SetAVTransportURI", &[("InstanceID", "0".into()), ("CurrentURI", url.into()), ("CurrentURIMetaData", meta)])?;
        soap(&r.av_control, AVT, "Play", &[("InstanceID", "0".into()), ("Speed", "1".into())])?;
        Ok(())
    }

    pub fn control(&self, id: &str, action: &str, arg: f64) -> Result<(), String> {
        let r = self.get(id)?;
        match action {
            "pause" => soap(&r.av_control, AVT, "Pause", &[("InstanceID", "0".into())]).map(|_| ()),
            "resume" => soap(&r.av_control, AVT, "Play", &[("InstanceID", "0".into()), ("Speed", "1".into())]).map(|_| ()),
            "stop" => soap(&r.av_control, AVT, "Stop", &[("InstanceID", "0".into())]).map(|_| ()),
            "seek" => soap(&r.av_control, AVT, "Seek", &[("InstanceID", "0".into()), ("Unit", "REL_TIME".into()), ("Target", hms(arg))]).map(|_| ()),
            "volume" => {
                let rc = r.rc_control.ok_or(crate::i18n::tr("у устройства нет регулировки громкости", "the device has no volume control"))?;
                let v = (arg.clamp(0.0, 1.0) * 100.0).round() as u32;
                soap(&rc, RC, "SetVolume", &[("InstanceID", "0".into()), ("Channel", "Master".into()), ("DesiredVolume", v.to_string())]).map(|_| ())
            }
            _ => Err(format!("unknown action {action}")),
        }
    }

    pub fn status(&self, id: &str) -> Result<Status, String> {
        let r = self.get(id)?;
        let transport = soap(&r.av_control, AVT, "GetTransportInfo", &[("InstanceID", "0".into())])?;
        let position = soap(&r.av_control, AVT, "GetPositionInfo", &[("InstanceID", "0".into())])?;
        Ok(Status {
            state: tag(&transport, "CurrentTransportState").unwrap_or("STOPPED").to_string(),
            position: tag(&position, "RelTime").map(parse_hms).unwrap_or(0.0),
            duration: tag(&position, "TrackDuration").map(parse_hms).unwrap_or(0.0),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DESC: &str = r#"<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>Kitchen &amp; Co</friendlyName><UDN>uuid:1234</UDN><serviceList><service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/RenderingControl/ctrl</controlURL></service><service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>AVTransport/ctrl</controlURL></service></serviceList></device></root>"#;

    /// Lists renderers on this network. `cargo test --lib -- --ignored --nocapture finds_renderers`
    #[test]
    #[ignore]
    fn finds_renderers() {
        for r in Cast::default().discover(Duration::from_secs(3)) {
            println!("found: {} ({}) -> {}", r.name, r.id, r.av_control);
        }
    }

    /// A fake renderer: answers SOAP actions over HTTP and records what it was asked.
    fn fake_renderer() -> (String, std::sync::Arc<Mutex<Vec<String>>>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/AVTransport/ctrl", listener.local_addr().unwrap());
        let log = std::sync::Arc::new(Mutex::new(Vec::new()));
        let seen = log.clone();
        std::thread::spawn(move || {
            for mut stream in listener.incoming().flatten() {
                let mut buf = vec![0u8; 16384];
                let mut got = 0;
                // Read headers and the body announced by Content-Length.
                loop {
                    let n = stream.read(&mut buf[got..]).unwrap_or(0);
                    if n == 0 {
                        break;
                    }
                    got += n;
                    let text = String::from_utf8_lossy(&buf[..got]).to_string();
                    if let Some(h) = text.find("\r\n\r\n") {
                        let len = text.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0))).unwrap_or(0);
                        if got >= h + 4 + len {
                            break;
                        }
                    }
                }
                let text = String::from_utf8_lossy(&buf[..got]).to_string();
                let action = text.lines().find_map(|l| l.to_ascii_lowercase().starts_with("soapaction").then(|| l.rsplit('#').next().unwrap_or("").trim_matches(|c| c == '"' || c == ' ').to_string())).unwrap_or_default();
                seen.lock().unwrap().push(format!("{action} {}", if text.contains("CurrentURI>http://music/stream") { "uri" } else { "" }));
                let body = match action.as_str() {
                    "GetTransportInfo" => "<CurrentTransportState>PLAYING</CurrentTransportState>",
                    "GetPositionInfo" => "<TrackDuration>0:03:28</TrackDuration><RelTime>0:00:42</RelTime>",
                    _ => "",
                };
                let reply = format!("<s:Envelope><s:Body><u:{action}Response>{body}</u:{action}Response></s:Body></s:Envelope>");
                let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/xml\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{reply}", reply.len());
            }
        });
        (url, log)
    }

    #[test]
    fn plays_and_reports_on_a_renderer() {
        let (url, log) = fake_renderer();
        let cast = Cast::default();
        cast.renderers.lock().unwrap().insert("dev".into(), Renderer { id: "dev".into(), name: "Fake".into(), av_control: url, rc_control: None });
        cast.play("dev", "http://music/stream?id=1", "audio/flac", "Song", "Artist", "Album", "", 208.0).unwrap();
        let s = cast.status("dev").unwrap();
        assert_eq!((s.state.as_str(), s.position, s.duration), ("PLAYING", 42.0, 208.0));
        cast.control("dev", "seek", 65.0).unwrap();
        assert!(cast.control("dev", "volume", 0.5).is_err(), "no RenderingControl on this device");
        let log = log.lock().unwrap().join(", ");
        assert!(log.contains("SetAVTransportURI uri") && log.contains("Play") && log.contains("Seek"), "{log}");
    }

    #[test]
    fn reads_a_device_description() {
        let r = parse_description("http://192.168.1.50:49152/desc.xml", DESC).unwrap();
        assert_eq!(r.name, "Kitchen & Co");
        assert_eq!(r.id, "uuid:1234");
        assert_eq!(r.av_control, "http://192.168.1.50:49152/AVTransport/ctrl");
        assert_eq!(r.rc_control.as_deref(), Some("http://192.168.1.50:49152/RenderingControl/ctrl"));
    }

    #[test]
    fn reads_soap_answers_and_times() {
        let answer = r#"<s:Envelope><s:Body><u:GetPositionInfoResponse xmlns:u="urn:schemas-upnp-org:service:AVTransport:1"><Track>1</Track><TrackDuration>0:03:28</TrackDuration><RelTime>0:01:05</RelTime></u:GetPositionInfoResponse></s:Body></s:Envelope>"#;
        assert_eq!(tag(answer, "TrackDuration").map(parse_hms), Some(208.0));
        assert_eq!(tag(answer, "RelTime").map(parse_hms), Some(65.0));
        assert_eq!(hms(3725.0), "1:02:05");
        let meta = didl("http://x/stream?id=1&f=raw", "audio/flac", "A <b>", "B", "C", "", 10.0);
        assert!(meta.contains("http://x/stream?id=1&amp;f=raw") && meta.contains("A &lt;b&gt;"));
    }
}
