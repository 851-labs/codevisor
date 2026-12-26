use crate::{commands::Command, location};
use anyhow::{Result, ensure};
use desktop_core::{Client, segment};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use url::Url;

#[derive(Clone, Deserialize)]
struct Credentials {
    username: String,
    password: String,
}

#[derive(Clone)]
pub struct Proxy {
    pub profile: String,
    pub web: Option<reqwest::Client>,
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
        let web = crate::suggestions::client(&base, &username, &password).ok();
        Ok(Self {
            profile,
            web,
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
        location::document(&saved.url).filter(location::shareable)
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
    committed: Option<Arc<Url>>,
    pub zoom: u16,
}

pub(super) const DEFAULT_ZOOM: u16 = 100;
const ZOOM: &[u16] = &[
    25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500,
];

impl Page {
    pub(super) fn begin_loading(&mut self) {
        if !self.loading
            && let Some(address) = self.committed.as_mut()
        {
            Arc::make_mut(address);
        }
        self.loading = true;
    }

    pub(super) fn shareable_address(&self) -> Option<&Arc<Url>> {
        self.committed
            .as_ref()
            .filter(|url| !self.loading && url.as_ref() == &self.url && location::shareable(url))
    }

    pub fn new(initial: Option<&str>) -> Self {
        let url = initial
            .and_then(location::navigation)
            .unwrap_or_else(|| Url::parse(location::HOME).unwrap());
        Self::opening(url)
    }

    pub fn blank() -> Self {
        let mut page = Self::opening(Url::parse("about:blank").unwrap());
        page.loading = false;
        page.committed = Some(Arc::new(page.url.clone()));
        page
    }

    fn opening(url: Url) -> Self {
        Self {
            url,
            back: false,
            forward: false,
            loading: true,
            last_visit: None,
            committed: None,
            zoom: DEFAULT_ZOOM,
        }
    }

    pub fn apply(&mut self, snapshot: Snapshot) -> Option<Visit> {
        let url = if self.url.as_str() == "about:blank" && snapshot.url == "about:blank" {
            self.url.clone()
        } else {
            location::document(&snapshot.url)?
        };
        let was_loading = self.loading;
        self.back = snapshot.back;
        self.forward = snapshot.forward;
        self.url = url;
        if snapshot.loading {
            self.begin_loading();
            return None;
        }
        self.loading = false;
        if was_loading || self.committed.as_deref() != Some(&self.url) {
            self.committed = Some(Arc::new(self.url.clone()));
        }
        let visit = Visit::from_page(&self.url, &snapshot.title)?;
        if !was_loading && self.last_visit.as_ref() == Some(&visit) {
            return None;
        }
        self.last_visit = Some(visit.clone());
        Some(visit)
    }

    pub fn restorable(&self) -> bool {
        !self.back && !self.forward && self.shareable_address().is_some()
    }

    pub fn clear_session(&mut self) {
        self.back = false;
        self.forward = false;
        self.committed = None;
    }

    pub fn cancel_provisional(&mut self) {
        if self.loading
            && let Some(url) = self.committed.as_deref()
        {
            self.url = url.clone();
        }
        self.loading = false;
    }

    pub fn zoom_target(&self, command: Command) -> Option<u16> {
        match command {
            Command::ZoomOut => ZOOM.iter().copied().rev().find(|&z| z < self.zoom),
            Command::ZoomIn => ZOOM.iter().copied().find(|&z| z > self.zoom),
            Command::ZoomReset if self.zoom != DEFAULT_ZOOM => Some(DEFAULT_ZOOM),
            _ => None,
        }
    }

    pub fn zoom_factor(&self) -> f64 {
        f64::from(self.zoom) / f64::from(DEFAULT_ZOOM)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dragging_excludes_sensitive_pages_and_incomplete_navigation() {
        let mut page = Page::new(Some("https://example.org"));
        assert!(page.shareable_address().is_none());
        for (url, permitted) in [
            (
                "http://ipv4-127-0-0-1.proxy.localhost:4000/one?x=1&y=2",
                true,
            ),
            ("https://example.org/account?access_token=secret", false),
            ("https://example.org/#id_token=secret", false),
        ] {
            page.apply(Snapshot {
                url: url.to_owned(),
                loading: true,
                ..Default::default()
            });
            assert!(page.shareable_address().is_none());
            page.apply(Snapshot {
                url: url.to_owned(),
                ..Default::default()
            });
            assert_eq!(page.shareable_address().is_some(), permitted);
            if permitted {
                assert_eq!(
                    page.shareable_address().unwrap().as_str(),
                    "http://127.0.0.1:4000/one?x=1&y=2"
                );
            }
        }
        assert!(Page::blank().shareable_address().is_none());
    }

    #[test]
    fn a_new_provisional_navigation_invalidates_a_drag_even_if_cancelled() {
        let mut page = Page::new(None);
        page.apply(Snapshot {
            url: "https://example.org/first".into(),
            ..Default::default()
        });
        let dragged = Arc::downgrade(page.shareable_address().unwrap());
        page.apply(Snapshot {
            url: "https://example.org/next".into(),
            loading: true,
            ..Default::default()
        });
        assert!(dragged.upgrade().is_none());
        page.cancel_provisional();
        assert_eq!(
            page.shareable_address().unwrap().as_str(),
            "https://example.org/first"
        );
        assert!(dragged.upgrade().is_none());
    }

    #[test]
    fn active_links_survive_title_updates_but_expire_on_navigation_and_teardown() {
        let mut page = Page::new(None);
        let state = |path: &str, title: &str| Snapshot {
            url: format!("https://example.org/{path}"),
            title: title.to_owned(),
            ..Default::default()
        };
        page.apply(state("a", "First"));
        let old = Arc::downgrade(page.shareable_address().unwrap());
        page.apply(state("a", "Renamed"));
        assert!(old.upgrade().is_some());
        page.apply(state("b", "Next"));
        assert!(old.upgrade().is_none());
        let current = Arc::downgrade(page.shareable_address().unwrap());
        page.clear_session();
        assert!(current.upgrade().is_none());
    }

    #[test]
    fn a_blank_child_waits_for_its_own_document_and_only_publishes_public_visits() {
        let mut page = Page::blank();
        assert_eq!(page.url.as_str(), "about:blank");
        assert_eq!(location::editable(&page.url), "");
        let snapshot = |url: &str, loading| Snapshot {
            url: url.into(),
            loading,
            ..Default::default()
        };
        assert!(page.apply(snapshot("about:blank", true)).is_none());
        assert!(page.loading);
        assert!(page.apply(snapshot("about:blank", false)).is_none());
        assert!(!page.loading);
        assert!(
            page.apply(snapshot("https://auth.test/?code=private", false))
                .is_none()
        );
        assert!(page.last_visit.is_none());
        let visit = page
            .apply(snapshot("http://proxy.localhost:8080/done", false))
            .unwrap();
        assert_eq!(visit.url, "http://localhost:8080/done");
    }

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
    fn provisional_placeholders_do_not_replace_a_real_document_or_its_history() {
        let mut page = Page::new(None);
        let document = page
            .apply(Snapshot {
                url: "https://docs.test/start".into(),
                back: true,
                ..Default::default()
            })
            .unwrap();
        for url in ["about:blank", "", "unqualified", "file:///tmp/index.html"] {
            assert!(
                page.apply(Snapshot {
                    url: url.into(),
                    title: "Placeholder".into(),
                    ..Default::default()
                })
                .is_none()
            );
            assert!(page.back);
            assert_eq!(page.url.as_str(), document.url);
        }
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
        page.cancel_provisional();
        assert!(!page.loading);
        assert_eq!(page.url.as_str(), document.url);
        assert_eq!(page.last_visit, Some(document));
    }

    #[test]
    fn stop_restores_the_previous_page_until_the_session_is_replaced() {
        let mut page = Page::new(None);
        let load = |page: &mut Page| {
            page.apply(Snapshot {
                url: "https://page.test/".into(),
                back: true,
                forward: true,
                ..Default::default()
            });
            page.apply(Snapshot {
                url: "https://next.test/".into(),
                loading: true,
                back: true,
                ..Default::default()
            });
        };
        load(&mut page);
        page.cancel_provisional();
        assert_eq!(page.url.as_str(), "https://page.test/");
        assert!(!page.loading && page.back);
        load(&mut page);
        page.clear_session();
        page.cancel_provisional();
        assert_eq!(page.url.as_str(), "https://next.test/");
        assert!(!page.back && !page.forward);
    }

    #[test]
    fn zoom_uses_browser_presets_and_stops_at_the_limits() {
        use Command::*;
        let mut page = Page::new(None);
        assert_eq!(page.zoom_target(ZoomReset), None);
        assert_eq!(page.zoom_target(ZoomIn), Some(110));
        assert_eq!(page.zoom_target(ZoomOut), Some(90));
        page.zoom = 500;
        assert_eq!(page.zoom_target(ZoomIn), None);
        assert_eq!(page.zoom_target(ZoomOut), Some(400));
        assert_eq!(page.zoom_target(ZoomReset), Some(100));
        page.zoom = 25;
        assert_eq!(page.zoom_target(ZoomOut), None);
        assert_eq!(page.zoom_target(ZoomIn), Some(33));
        assert_eq!(page.zoom_target(ZoomReset), Some(100));
        assert_eq!(page.zoom_target(ZoomMenu), None);
    }
}
