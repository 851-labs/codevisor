use crate::location;
use anyhow::{Result, ensure};
use desktop_core::{Client, segment};
use serde::{Deserialize, Serialize};
use url::Url;

#[derive(Clone, Deserialize)]
struct Credentials {
    username: String,
    password: String,
}

#[derive(Clone)]
pub struct Proxy {
    pub profile: String,
    pub search: Option<reqwest::Client>,
    pub base: Url,
    pub username: String,
    pub password: String,
}

impl Proxy {
    pub async fn connect(client: &Client, profile: String) -> Result<Self> {
        let base = Url::parse(client.base_url())?;
        ensure!(location::is_web(&base), "Invalid machine address");
        let Credentials { username, password } =
            client.post("/v1/browser/proxy-session", &()).await?;
        ensure!(
            !username.is_empty() && !password.is_empty(),
            "Missing proxy session"
        );
        let search = crate::suggestions::client(&base, &username, &password).ok();
        Ok(Self {
            profile,
            search,
            base,
            username,
            password,
        })
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Visit {
    pub url: String,
    pub title: String,
}

#[derive(Deserialize)]
struct Navigation {
    navigation: Option<Visit>,
}

impl Visit {
    pub fn from_page(url: &Url, title: &str) -> Option<Self> {
        if !location::shareable(url) {
            return None;
        }
        let title = title.trim();
        let label = if title.is_empty()
            || crate::privacy::sensitive(title)
            || title.contains(char::is_control)
        {
            url.host_str().unwrap_or("Browser").to_owned()
        } else {
            title.chars().take(512).collect()
        };
        Some(Self {
            url: url.to_string(),
            title: label,
        })
    }

    pub async fn restore(client: &Client, pane_id: &str) -> Option<Url> {
        let path = state_path(pane_id)?;
        let saved = client.get::<Navigation>(&path).await.ok()?.navigation?;
        location::navigation(&saved.url).filter(location::shareable)
    }

    pub async fn publish(&self, client: &Client, pane_id: &str) -> Result<()> {
        if let Some(path) = state_path(pane_id) {
            client.put::<serde_json::Value>(&path, self).await?;
        }
        Ok(())
    }
}

fn state_path(pane_id: &str) -> Option<String> {
    let id = pane_id.to_ascii_lowercase();
    if !(1..=80).contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return None;
    }
    Some(format!("/v1/browser/state/panes/{}", segment(&id)))
}

#[derive(Default, Deserialize, PartialEq, Eq, Debug)]
pub struct Snapshot {
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub title: String,
    pub loading: bool,
    pub back: bool,
    pub forward: bool,
}

pub struct Page {
    pub url: Url,
    pub back: bool,
    pub forward: bool,
    pub loading: bool,
    pub last_visit: Option<Visit>,
    committed: Option<Url>,
    pub zoom: u16,
}

const ZOOM: &[u16] = &[
    25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500,
];

impl Page {
    pub fn new(initial: Option<&str>) -> Self {
        let url = initial
            .filter(|url| !location::contains_plugin_path(url))
            .and_then(location::navigation)
            .unwrap_or_else(|| Url::parse(location::HOME).unwrap());
        Self {
            url,
            back: false,
            forward: false,
            loading: true,
            last_visit: None,
            committed: None,
            zoom: 100,
        }
    }

    pub fn apply(&mut self, snapshot: Snapshot) -> Option<Visit> {
        let was_loading = self.loading;
        self.loading = snapshot.loading;
        self.back = snapshot.back;
        self.forward = snapshot.forward;
        self.url = location::navigation(&snapshot.url)?;
        if self.loading {
            return None;
        }
        self.committed = Some(self.url.clone());
        let visit = Visit::from_page(&self.url, &snapshot.title)?;
        if !was_loading && self.last_visit.as_ref() == Some(&visit) {
            return None;
        }
        self.last_visit = Some(visit.clone());
        Some(visit)
    }

    pub fn download_started(&mut self) {
        if self.loading
            && let Some(url) = &self.committed
        {
            self.url = url.clone();
        }
        self.loading = false;
    }

    pub fn zoom_target(&self, step: i8) -> Option<u16> {
        match step.cmp(&0) {
            std::cmp::Ordering::Less => ZOOM.iter().copied().rev().find(|&z| z < self.zoom),
            std::cmp::Ordering::Greater => ZOOM.iter().copied().find(|&z| z > self.zoom),
            std::cmp::Ordering::Equal => Some(100),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn publish_only_finished_public_locations_even_when_a_title_changes() {
        let mut page = Page::new(None);
        let state = |url: &str, title: &str, loading| Snapshot {
            url: url.into(),
            title: title.into(),
            back: true,
            forward: false,
            loading,
        };
        assert!(
            page.apply(state("https://auth.test/", "Start", true))
                .is_none()
        );
        assert!(
            page.apply(state("https://auth.test/?code=one", "one", false))
                .is_none()
        );
        assert!(!page.loading && page.back);
        let url = "http://proxy.localhost:8080/home";
        assert_eq!(
            page.apply(state(url, "", false)),
            Some(Visit {
                url: "http://localhost:8080/home".into(),
                title: "localhost".into(),
            })
        );
        assert_eq!(page.apply(state(url, "Home", false)).unwrap().title, "Home");
        assert!(page.apply(state(url, "Home", false)).is_none());
        assert!(page.apply(state("about:blank", "Blank", false)).is_none());
        assert_eq!(page.url.as_str(), "http://localhost:8080/home");
    }

    #[test]
    fn a_public_page_cannot_publish_credentials_or_proxy_aliases_in_its_title() {
        let url = Url::parse("https://example.org/").unwrap();
        for title in [
            "Sign in ?token=secret",
            "http://proxy.localhost:1234",
            "Bearer example",
        ] {
            assert_eq!(Visit::from_page(&url, title).unwrap().title, "example.org");
        }
    }

    #[test]
    fn a_real_reload_can_repopulate_cleared_history_but_idle_snapshots_cannot() {
        let mut page = Page::new(None);
        let snapshot = |loading| Snapshot {
            url: "https://reload.test/".into(),
            loading,
            ..Default::default()
        };
        let first = page.apply(snapshot(false)).unwrap();
        assert_eq!(page.apply(snapshot(false)), None);
        assert_eq!(page.apply(snapshot(true)), None);
        assert_eq!(page.apply(snapshot(false)), Some(first));
    }

    #[test]
    fn downloads_restore_the_document_instead_of_publishing_a_provisional_url() {
        let mut page = Page::new(None);
        let document = page
            .apply(Snapshot {
                url: "https://example.org/".into(),
                ..Default::default()
            })
            .unwrap();
        assert!(
            page.apply(Snapshot {
                url: "https://example.org/download?token=test".into(),
                loading: true,
                ..Default::default()
            })
            .is_none()
        );
        page.download_started();
        assert!(!page.loading);
        assert_eq!(page.url.as_str(), document.url);
        assert_eq!(page.last_visit, Some(document));
    }

    #[test]
    fn zoom_uses_browser_presets_and_stops_at_the_limits() {
        let mut page = Page::new(None);
        assert_eq!(page.zoom_target(1), Some(110));
        assert_eq!(page.zoom_target(-1), Some(90));
        page.zoom = 500;
        assert_eq!(page.zoom_target(1), None);
        page.zoom = 25;
        assert_eq!(page.zoom_target(-1), None);
        assert_eq!(page.zoom_target(0), Some(100));
    }
}
