#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::WebView;
#[cfg(target_os = "macos")]
pub(crate) use macos::finished;

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::WebView;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::WebView;

#[cfg(any(test, not(target_os = "macos")))]
pub(crate) mod keys;

use crate::{
    BrowserEvent, location,
    navigation::{Proxy, Snapshot},
    plugin::{Launch, Message},
};
use async_channel::Sender;
use std::rc::Rc;
use url::Url;

#[derive(Clone)]
pub enum Config {
    Browser(Proxy),
    Plugin {
        launch: Launch,
        pane_id: String,
        dark: bool,
    },
}

#[derive(Clone, Copy)]
pub enum Action {
    Back,
    Forward,
    Reload { bypass_cache: bool },
    Stop,
    Zoom(f64),
}

pub enum Event {
    Download(String, Box<dyn crate::downloads::Transfer>),
    DownloadFailed,
    Ready,
    #[cfg(target_os = "linux")]
    PageFocused,
    State(Snapshot),
    Failed(Failure),
    Navigate(Url),
    Emit(BrowserEvent),
    Plugin(Message),
    Found(u64, [usize; 2]),
    #[cfg(not(target_os = "macos"))]
    Key(keys::Shortcut),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Failure {
    Network,
    Unauthorized,
    Http(u16),
    Terminated,
    Unavailable,
    Offline,
    Certificate,
    Timeout,
    Dns,
    Refused,
    Redirects,
}

/// Native callbacks run while the app may already be borrowed by GPUI.
/// Never update the entity directly from a WebKit or WebView2 callback.
#[derive(Clone)]
pub struct Events {
    sender: Sender<Event>,
    plugin: Option<Launch>,
    password: Option<Rc<str>>,
}

impl Events {
    pub fn new(sender: Sender<Event>, config: &Config) -> Self {
        let (plugin, password) = match config {
            Config::Browser(proxy) => (None, Some(Rc::from(proxy.password.as_str()))),
            Config::Plugin { launch, .. } => (Some(launch.clone()), None),
        };
        Self {
            sender,
            plugin,
            password,
        }
    }

    pub fn send(&self, event: Event) {
        let _ = self.sender.try_send(event);
    }

    fn reflects_password(&self, value: &str) -> bool {
        self.password
            .as_deref()
            .is_some_and(|secret| crate::privacy::reflects(value, secret))
    }

    pub fn download(
        &self,
        source: &str,
        name: String,
        transfer: Box<dyn crate::downloads::Transfer>,
    ) {
        if self.plugin.is_some() {
            return;
        }
        let Some(name) = self.download_name(source, name) else {
            self.send(Event::DownloadFailed);
            return;
        };
        self.send(Event::Download(name, transfer));
    }

    fn download_name(&self, source: &str, name: String) -> Option<String> {
        if self.reflects_password(source) || location::contains_plugin_path(source) {
            return None;
        }
        let url = Url::parse(source).ok()?;
        if !location::is_web(&url) && !matches!(url.scheme(), "blob" | "data") {
            return None;
        }
        let reflected = url.query_pairs().any(|(key, value)| {
            crate::privacy::private_key(&key.to_ascii_lowercase())
                && crate::privacy::reflects(&name, &value)
        });
        if reflected || self.reflects_password(&name) || crate::privacy::sensitive(&name) {
            return Some("download".into());
        }
        Some(name)
    }

    pub fn message(&self, source: &str, payload: &str) {
        if let Some(message) = self
            .plugin
            .as_ref()
            .and_then(|launch| launch.message(source, payload))
        {
            self.send(Event::Plugin(message));
        }
    }

    pub fn state(&self, mut snapshot: Snapshot) {
        if self.plugin.is_some() {
            snapshot.url.clear();
            snapshot.title.clear();
            snapshot.back = false;
            snapshot.forward = false;
        }
        if self.reflects_password(&snapshot.url) {
            snapshot.url.clear();
        }
        if self.reflects_password(&snapshot.title) {
            snapshot.title.clear();
        }
        self.send(Event::State(snapshot));
    }

    pub fn find_result(&self, revision: u64, data: &str) {
        if let Ok(counts) = serde_json::from_str(data) {
            self.send(Event::Found(revision, counts));
        }
    }

    pub fn allow(&self, text: &str, frame: Frame) -> bool {
        if self.reflects_password(text) {
            return false;
        }
        let Ok(url) = Url::parse(text) else {
            return false;
        };
        if frame == Frame::Child {
            return matches!(url.scheme(), "about" | "data" | "blob") || location::is_web(&url);
        }
        if let Some(id) = location::session(&url) {
            self.send(Event::Emit(BrowserEvent::OpenSession(id)));
            return false;
        }
        if let Some(launch) = &self.plugin {
            if frame != Frame::Popup && launch.is_shell(&url) {
                return true;
            }
            if matches!(frame, Frame::Main | Frame::Popup)
                && let Some(external) = launch.external(text)
            {
                self.send(Event::Plugin(Message::Open(external)));
            }
            return false;
        }
        if text == "about:blank" {
            return frame != Frame::Popup;
        }
        if !location::is_web(&url) || location::contains_plugin_path(text) {
            return false;
        }
        if frame == Frame::Popup {
            if let Some(target) = location::navigation(text).filter(location::shareable) {
                self.send(Event::Emit(BrowserEvent::NewTab(target.into())));
            }
            return false;
        }
        if frame == Frame::Main && !cfg!(target_os = "windows") {
            let target = location::proxied(&url);
            if target != url {
                self.send(Event::Navigate(target));
                return false;
            }
        }
        true
    }
}

#[derive(PartialEq, Eq, Clone, Copy)]
pub enum Frame {
    Main,
    Child,
    Popup,
    Response,
}

pub fn target(url: &Url) -> Url {
    if cfg!(target_os = "windows") {
        url.clone()
    } else {
        location::proxied(url)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_downloads_cannot_import_plugin_content_or_display_credentials() {
        let (sender, _) = async_channel::unbounded();
        let events = Events {
            sender,
            plugin: None,
            password: Some(Rc::from("synthetic-password")),
        };
        for source in [
            "file:///tmp/test",
            "https://local.test/v1/plugins/apps/one?token=test",
            "https://example.org/%73ynthetic-password",
        ] {
            assert_eq!(events.download_name(source, "file".into()), None);
        }
        let source = "https://example.org/report?token=private-value";
        for name in [
            "%70rivate-value.csv",
            "synthetic-password",
            "http://proxy.localhost:123/",
        ] {
            assert_eq!(
                events.download_name(source, name.into()).as_deref(),
                Some("download")
            );
        }
        assert_eq!(
            events.download_name(source, "report.csv".into()).as_deref(),
            Some("report.csv")
        );
        assert_eq!(
            events
                .download_name("blob:https://example.org/test", "export.txt".into())
                .as_deref(),
            Some("export.txt")
        );
    }

    #[test]
    fn popup_destinations_are_filtered_before_a_workspace_event_is_created() {
        let (sender, receiver) = async_channel::unbounded();
        let events = Events {
            sender,
            plugin: None,
            password: Some(Rc::from("synthetic-credential")),
        };
        for address in [
            "https://host/path/%73ynthetic-credential",
            "file:///tmp",
            "javascript:alert(1)",
            "http://host/?code=one",
            "https://host/v1/plugins/panes/token/",
            "codevisor://session/not-an-id",
        ] {
            assert!(!events.allow(address, Frame::Popup));
        }
        assert!(receiver.is_empty());
        events.state(Snapshot {
            url: "https://site.test/".into(),
            title: "test synthetic-credential".into(),
            ..Default::default()
        });
        assert!(
            matches!(receiver.try_recv(), Ok(Event::State(snapshot)) if snapshot.title.is_empty())
        );
        assert!(!events.allow("https://example.net/", Frame::Popup));
        assert!(
            matches!(receiver.try_recv(), Ok(Event::Emit(BrowserEvent::NewTab(url))) if url == "https://example.net/")
        );
        assert!(!events.allow(
            "codevisor://session/e90e88f6-a448-4b20-a9f3-205089c3eec5",
            Frame::Main
        ));
        assert!(
            matches!(receiver.try_recv(), Ok(Event::Emit(BrowserEvent::OpenSession(id))) if id == "e90e88f6-a448-4b20-a9f3-205089c3eec5")
        );
    }
}
