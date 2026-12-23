#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::WebView;

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::WebView;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::WebView;

use crate::{
    BrowserEvent, location,
    navigation::{Proxy, Snapshot},
    plugin::{Launch, Message},
};
use async_channel::Sender;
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
    Ready,
    State(Snapshot),
    Failed(Failure),
    Navigate(Url),
    Emit(BrowserEvent),
    Plugin(Message),
    Found(u64, [usize; 2]),
    #[cfg(not(target_os = "macos"))]
    Key(crate::commands::Command),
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
}

impl Events {
    pub fn new(sender: Sender<Event>, config: &Config) -> Self {
        let plugin = match config {
            Config::Browser(_) => None,
            Config::Plugin { launch, .. } => Some(launch.clone()),
        };
        Self { sender, plugin }
    }

    pub fn send(&self, event: Event) {
        let _ = self.sender.try_send(event);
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
        self.send(Event::State(snapshot));
    }

    pub fn find_result(&self, revision: u64, data: &str) {
        if let Ok(counts) = serde_json::from_str(data) {
            self.send(Event::Found(revision, counts));
        }
    }

    pub fn allow(&self, text: &str, frame: Frame) -> bool {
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
    fn popup_destinations_are_filtered_before_a_workspace_event_is_created() {
        let (sender, receiver) = async_channel::unbounded();
        let events = Events {
            sender,
            plugin: None,
        };
        for address in [
            "file:///tmp",
            "javascript:alert(1)",
            "http://host/?code=one",
            "https://host/v1/plugins/panes/token/",
            "codevisor://session/not-an-id",
        ] {
            assert!(!events.allow(address, Frame::Popup));
        }
        assert!(receiver.is_empty());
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
