#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::WebView;
#[cfg(target_os = "macos")]
pub(crate) use macos::{clear_store, finished};

#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
pub use windows::WebView;
#[cfg(target_os = "windows")]
pub(crate) use windows::clear_store;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub use linux::WebView;
#[cfg(target_os = "linux")]
pub(crate) use linux::{inline_previews, reset};

mod failure;
#[cfg(any(test, not(target_os = "macos")))]
pub(crate) mod keys;
pub use failure::Failure;
mod links;
#[cfg(any(test, target_os = "windows"))]
mod loading;
mod popup;
pub(crate) use popup::{PendingPopup, PopupRequest};
mod query;
pub(crate) use query::{PreviewQuery, ScrollPosition};

use crate::{
    BrowserEvent, BrowserLinkDestination, BrowserRoute, location,
    navigation::{Proxy, Snapshot},
    plugin::{Launch, Message},
};
use async_channel::Sender;
use std::rc::Rc;
use url::Url;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Preview {
    Html,
    Model,
}

#[derive(Clone)]
pub enum Config {
    Preview(Preview),
    Browser(Proxy),
    Plugin {
        launch: Launch,
        pane_id: String,
        dark: bool,
    },
}

impl Config {
    fn preview(&self) -> Option<Preview> {
        match self {
            Self::Preview(preview) => Some(*preview),
            _ => None,
        }
    }
}

#[derive(Clone, Copy)]
pub enum Action {
    Back,
    Forward,
    Reload {
        bypass_cache: bool,
    },
    Stop,
    Zoom(f64),
    #[cfg(not(target_os = "macos"))]
    DeveloperTools,
}

#[derive(Clone, Copy)]
#[repr(u8)]
pub enum Query {
    Find,
    Document,
    Activity,
    Discardable,
}

pub enum Event {
    Download(String, Box<dyn crate::downloads::Transfer>),
    DownloadFailed,
    Ready,
    PreviewLoaded(Preview),
    PreviewLink(crate::html::Link),
    #[cfg(target_os = "windows")]
    Cancelled,
    #[cfg(target_os = "linux")]
    PageFocused,
    PagePressed(std::time::Instant),
    State(Snapshot),
    Failed(Failure),
    FailedAt(Failure, Url),
    Navigate(Url),
    Emit(BrowserEvent),
    Route(BrowserRoute),
    Popup(PendingPopup, BrowserLinkDestination),
    CopyLink(String),
    Plugin(Message),
    Found(u64, [usize; 2]),
    Document(u64, crate::document::Snapshot),
    Activity(u64, bool),
    Discardable(u64, Option<Url>),
    #[cfg(not(target_os = "macos"))]
    Key(keys::Shortcut),
}

impl Event {
    fn for_preview(&self) -> bool {
        match self {
            Self::Ready | Self::Failed(_) => true,
            #[cfg(target_os = "windows")]
            Self::Cancelled => true,
            #[cfg(target_os = "linux")]
            Self::PageFocused => true,
            #[cfg(not(target_os = "macos"))]
            Self::Key(keys::Shortcut::Desktop(_)) => true,
            _ => false,
        }
    }
}

#[derive(Clone)]
pub struct Events {
    sender: Sender<Event>,
    plugin: Option<Launch>,
    password: Option<Rc<str>>,
    preview: Option<Preview>,
    popup: Option<Rc<popup::PopupScope>>,
}

impl Events {
    pub fn new(sender: Sender<Event>, config: &Config) -> Self {
        let (plugin, password) = match config {
            Config::Preview(_) => (None, None),
            Config::Browser(proxy) => (None, Some(Rc::from(proxy.password.as_str()))),
            Config::Plugin { launch, .. } => (Some(launch.clone()), None),
        };
        Self {
            sender,
            plugin,
            password,
            preview: config.preview(),
            popup: None,
        }
    }

    pub fn is_preview(&self) -> bool {
        self.preview.is_some()
    }

    fn is_model(&self) -> bool {
        self.preview == Some(Preview::Model)
    }

    fn accepts_document(&self, document: &str) -> bool {
        match self.preview {
            Some(Preview::Model) => document == crate::model::PAGE,
            Some(Preview::Html) => true,
            None => false,
        }
    }

    fn preview_loaded(&self) {
        if let Some(kind) = self.preview {
            self.send(Event::PreviewLoaded(kind));
        }
    }

    fn preview_link(&self, url: &str) {
        if self.preview == Some(Preview::Html)
            && let Some(link) = crate::html::Link::parse(url)
        {
            self.send(Event::PreviewLink(link));
        }
    }

    pub fn send(&self, event: Event) {
        if let Event::PreviewLoaded(kind) = &event {
            if self.preview != Some(*kind) {
                return;
            }
        } else if matches!(event, Event::PreviewLink(_)) {
            if self.preview != Some(Preview::Html) {
                return;
            }
        } else if self.is_preview() && !event.for_preview() {
            return;
        }
        if self
            .popup
            .as_ref()
            .is_some_and(|scope| !scope.can_queue(self.sender.len()))
        {
            return;
        }
        let _ = self.sender.try_send(event);
    }

    fn page_pressed(&self) {
        self.send(Event::PagePressed(std::time::Instant::now()));
    }

    fn closed_by_page(&self) {
        if self.plugin.is_none() {
            self.send(Event::Route(BrowserRoute::Close));
            if let Some(scope) = &self.popup {
                scope.close();
            }
        }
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
        if self.is_preview() || self.plugin.is_some() {
            return;
        }
        let Some(name) = self.download_name(source, name) else {
            self.send(Event::DownloadFailed);
            return;
        };
        self.send(Event::Download(name, transfer));
    }

    fn download_name(&self, source: &str, name: String) -> Option<String> {
        let url = Url::parse(source).ok()?;
        if self.reflects_password(source) || location::plugin_path(source, &url) {
            return None;
        }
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

    pub fn evaluated(&self, query: Query, revision: u64, data: &str) {
        if self.is_preview() || self.plugin.is_some() || data.len() > 160 * 1024 {
            return;
        }
        match query {
            Query::Discardable => {
                let url = serde_json::from_str::<(bool, String)>(data)
                    .ok()
                    .filter(|(idle, page)| *idle && !self.reflects_password(page))
                    .and_then(|(_, page)| location::document(&page))
                    .filter(location::shareable);
                self.send(Event::Discardable(revision, url));
            }
            Query::Activity => {
                if let Ok([idle]) = serde_json::from_str::<[bool; 1]>(data) {
                    self.send(Event::Activity(revision, idle));
                }
            }
            Query::Find => {
                if let Ok(counts) = serde_json::from_str(data) {
                    self.send(Event::Found(revision, counts));
                }
            }
            Query::Document => {
                if let Ok(mut state) = serde_json::from_str::<crate::document::Snapshot>(data)
                    && !self.reflects_password(&state.page)
                {
                    if let Some(icons) = &mut state.icons {
                        icons.truncate(16);
                        icons.retain(|url| !self.reflects_password(url));
                    }
                    self.send(Event::Document(revision, state));
                }
            }
        }
    }

    fn accepts_navigation(&self, text: &str) -> bool {
        !self.is_preview()
            && !self.reflects_password(text)
            && self
                .popup
                .as_ref()
                .is_none_or(|scope| !self.sender.is_closed() && scope.active())
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    fn post_target(&self, address: &str) -> Option<Url> {
        if self.plugin.is_some() || !self.allow(address, Frame::Response) {
            return None;
        }
        let url = Url::parse(address).ok()?;
        let target = target(&url);
        (target != url).then_some(target)
    }

    pub fn allow(&self, text: &str, frame: Frame) -> bool {
        if self.is_preview() {
            return !self.sender.is_closed()
                && matches!(frame, Frame::Main | Frame::Response)
                && (text == "about:blank" || text.starts_with("about:blank#"));
        }
        if !self.accepts_navigation(text) {
            return false;
        }
        let Ok(url) = Url::parse(text) else {
            return false;
        };
        if location::plugin_path(text, &url) {
            let Some(launch) = &self.plugin else {
                return false;
            };
            if frame == Frame::Child {
                return launch.is_frame(&url);
            }
        }
        if frame == Frame::Child {
            return matches!(url.scheme(), "about" | "data" | "blob") || location::is_web(&url);
        }
        let navigation = matches!(frame, Frame::Main | Frame::Popup(_));
        if navigation
            && let Some(id) = location::session(text)
            && !self
                .plugin
                .as_ref()
                .is_some_and(|launch| launch.contains_secret(text))
        {
            self.send(Event::Emit(BrowserEvent::OpenSession(id)));
            return false;
        }
        if let Some(launch) = &self.plugin {
            if !matches!(frame, Frame::Popup(_)) && launch.is_shell(&url) {
                return true;
            }
            if navigation && let Some(external) = launch.external(text) {
                self.send(Event::Plugin(Message::Open(external)));
            }
            return false;
        }
        if navigation && location::sign_in_return(text) {
            self.send(Event::Route(BrowserRoute::SignInReturn));
            return false;
        }
        if text == "about:blank" {
            return !matches!(frame, Frame::Popup(_));
        }
        if !location::is_web(&url) {
            return false;
        }
        if let Frame::Popup(destination) = frame {
            if let Some(link) = self.link(text) {
                self.open_link(&link, destination);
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
    Popup(BrowserLinkDestination),
    Response,
}

impl Frame {
    fn popup(tab: bool, shift: bool, alt: bool) -> Self {
        use BrowserLinkDestination::*;
        Self::Popup(match (tab, shift, alt) {
            (true, _, true) => SplitRight,
            (true, false, _) => BackgroundTab,
            (false, true, _) => Window,
            _ => ForegroundTab,
        })
    }
}

pub fn target(url: &Url) -> Url {
    if cfg!(target_os = "windows") {
        url.clone()
    } else {
        location::proxied(url)
    }
}

#[cfg(test)]
mod tests;
