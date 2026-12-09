//! Public photos of artists the server has no picture for (Deezer's catalogue, no key needed).
//! The page cannot ask Deezer itself: its API sends no CORS headers.

use std::time::Duration;

use serde_json::Value;

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(6)))
        .user_agent("SoSamb0-Music (music player)")
        .build()
        .into()
}

/// Lowercase letters and digits only: "AC/DC" and "ac dc", "Beyoncé" and "BEYONCÉ" compare equal.
fn norm(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

/// The photo of the artist with exactly this name, from a Deezer search answer. For an artist
/// without a photo Deezer leaves the image hash out of the URL (`/images/artist//500x500…`, a grey
/// silhouette): skipped, as are near matches, so that nobody gets a stranger's face.
fn pick(body: &Value, name: &str) -> Option<String> {
    let want = norm(name);
    if want.is_empty() {
        return None;
    }
    body["data"].as_array()?.iter().find_map(|a| {
        let same = norm(a["name"].as_str()?) == want;
        let url = a["picture_big"].as_str()?;
        (same && url.starts_with("https://") && !url.contains("/artist//")).then(|| url.to_string())
    })
}

/// A public https URL of the artist's photo, if Deezer knows the artist and has one.
pub fn find(name: &str) -> Option<String> {
    let text = agent()
        .get("https://api.deezer.com/search/artist")
        .query("q", name)
        .query("limit", "10")
        .call()
        .ok()?
        .into_body()
        .read_to_string()
        .ok()?;
    pick(&serde_json::from_str(&text).ok()?, name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn picks_only_the_same_name_with_a_real_photo() {
        let body = json!({ "data": [
            { "name": "Dre Island", "picture_big": "https://x/images/artist/aa/500x500.jpg" },
            { "name": "Dr. Dre", "picture_big": "https://x/images/artist//500x500.jpg" },
            { "name": "DR DRE", "picture_big": "https://x/images/artist/bb/500x500.jpg" }
        ]});
        assert_eq!(pick(&body, "Dr. Dre").as_deref(), Some("https://x/images/artist/bb/500x500.jpg"));
        assert_eq!(pick(&body, "Snoop Dogg"), None);
        assert_eq!(pick(&body, "..."), None);
    }

    /// Hits Deezer: `cargo test --lib -- --ignored live_artist_photo`.
    #[test]
    #[ignore]
    fn live_artist_photo() {
        let url = find("Radiohead");
        println!("{url:?}");
        assert!(url.is_some_and(|u| u.starts_with("https://")));
    }
}
