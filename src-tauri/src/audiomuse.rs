//! Requests to AudioMuse-AI's own API (text search, "For you", moods) for the interface.
//!
//! The page cannot ask AudioMuse itself: its API sends no CORS headers. The token AudioMuse wants
//! (`Authorization: Bearer`) is read here from the system's secret store, so it never sits in the
//! page's storage. Only `/api/…` paths are allowed: the command must not become a way to reach
//! anything else on the network.

use std::time::Duration;

use serde_json::Value;

/// Name of the token in the secret store (`secret_set` from the settings page).
const TOKEN: &str = "audiomuse-token";

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(4)))
        .timeout_global(Some(Duration::from_secs(20)))
        .http_status_as_error(false)
        // Without a valid token AudioMuse redirects to its login page: report that, don't follow it.
        .max_redirects(0)
        .user_agent("SoSamb0-Music (music player)")
        .build()
        .into()
}

/// `/api/…` without tricks: no scheme, no host, no climbing out with `..`.
fn allowed(path: &str) -> bool {
    path.starts_with("/api/") && !path.contains("..") && !path.contains("://") && !path.contains('\\') && !path.contains('#')
}

/// `http(s)://host[:port]`, nothing after it but slashes.
fn base(url: &str) -> Option<String> {
    let url = url.trim().trim_end_matches('/');
    let rest = url.strip_prefix("http://").or_else(|| url.strip_prefix("https://"))?;
    (!rest.is_empty() && !rest.contains('/') && !rest.contains('?') && !rest.contains('@')).then(|| url.to_string())
}

/// Errors are short codes the interface turns into text: `unreachable`, `auth`, `no-token`,
/// `http <status>`, `bad-url`, `bad-path`, `bad-answer`.
fn request(url: &str, method: &str, path: &str, body: Option<Value>, token: Option<String>) -> Result<Value, String> {
    let base = base(url).ok_or("bad-url")?;
    if !allowed(path) {
        return Err("bad-path".into());
    }
    let token = token.filter(|t| !t.trim().is_empty()).ok_or("no-token")?;
    let full = format!("{base}{path}");
    let auth = format!("Bearer {}", token.trim());
    let agent = agent();
    let response = match method {
        "GET" => agent.get(&full).header("Authorization", &auth).header("Accept", "application/json").call(),
        "POST" => agent
            .post(&full)
            .header("Authorization", &auth)
            .header("Accept", "application/json")
            .content_type("application/json")
            .send(body.unwrap_or(Value::Null).to_string()),
        _ => return Err("bad-method".into()),
    };
    let mut response = response.map_err(|_| "unreachable".to_string())?;
    let status = response.status().as_u16();
    if status == 401 || status == 403 || (300..400).contains(&status) {
        return Err("auth".into());
    }
    let html = response.headers().get("content-type").and_then(|v| v.to_str().ok()).is_some_and(|v| v.contains("text/html"));
    let text = response.body_mut().read_to_string().map_err(|_| "bad-answer".to_string())?;
    if !(200..300).contains(&status) {
        return Err(format!("http {status}"));
    }
    if html {
        return Err("auth".into());
    }
    serde_json::from_str(&text).map_err(|_| "bad-answer".into())
}

/// One request to AudioMuse: `url` is its address from the settings, `path` starts with `/api/`.
#[tauri::command]
pub async fn audiomuse_request(url: String, method: String, path: String, body: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let token = crate::secrets::secret_get(TOKEN.to_string());
        request(&url, &method, &path, body, token)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_api_paths() {
        assert!(allowed("/api/similar_tracks?item_id=abc&n=10"));
        assert!(allowed("/api/clap/search"));
        assert!(!allowed("/plugins/x"));
        assert!(!allowed("/api/../plugins"));
        assert!(!allowed("http://evil/api/x"));
        assert!(!allowed("api/x"));
        assert!(!allowed("/api/x\\..\\y"));
    }

    #[test]
    fn base_address_only() {
        assert_eq!(base("http://host:8765/").as_deref(), Some("http://host:8765"));
        assert_eq!(base("https://music.example").as_deref(), Some("https://music.example"));
        assert_eq!(base("http://host:8765/api"), None);
        assert_eq!(base("ftp://host"), None);
        assert_eq!(base("http://user@host"), None);
        assert_eq!(base("http://"), None);
    }

    #[test]
    fn refuses_without_token_or_bad_path() {
        assert_eq!(request("http://127.0.0.1:9", "GET", "/api/x", None, None).unwrap_err(), "no-token");
        assert_eq!(request("http://127.0.0.1:9", "GET", "/x", None, Some("t".into())).unwrap_err(), "bad-path");
        assert_eq!(request("nope", "GET", "/api/x", None, Some("t".into())).unwrap_err(), "bad-url");
    }
}
