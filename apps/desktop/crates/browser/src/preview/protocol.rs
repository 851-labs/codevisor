use crate::{location, privacy};
use gpui::RenderImage;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use uuid::Uuid;

pub(super) fn path(session: Uuid) -> String {
    format!("/v1/live-preview/socket?sessionId={session}")
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PreviewTool {
    Computer,
    Browser,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum State {
    Inactive,
    Active,
    Idle,
    Stopped,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub(super) enum Message {
    Tool {
        tool: PreviewTool,
    },
    Status {
        state: State,
        #[serde(default)]
        title: String,
        #[serde(default)]
        url: String,
    },
    Frame {
        data: String,
    },
}

impl Message {
    pub fn parse(bytes: &[u8]) -> Option<Self> {
        if bytes.len() > 4 * 1024 * 1024 {
            return None;
        }
        serde_json::from_slice(bytes).ok()
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "lowercase")]
pub(super) enum Command {
    Watch { dimension: u16 },
    Unwatch,
}

#[derive(Clone, Default)]
pub(super) struct Preview {
    pub active: bool,
    pub reload: u64,
    pub stream: u64,
    pub title: String,
    pub tool: Option<PreviewTool>,
    pub frame: Option<Arc<RenderImage>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Settings {
    pub dimension: u16,
    pub paused: bool,
    pub dismissed: Option<u64>,
    pub reload: u64,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            dimension: 1280,
            paused: false,
            dismissed: None,
            reload: 0,
        }
    }
}

impl Settings {
    pub fn initial(dismissed: bool) -> Self {
        Self {
            dismissed: dismissed.then_some(0),
            ..Self::default()
        }
    }

    pub fn resume_after(&mut self, preview: &Preview) -> bool {
        if self
            .dismissed
            .is_some_and(|stream| stream != preview.stream)
        {
            self.dismissed = None;
            return true;
        }
        false
    }

    pub fn watching(&self, preview: &Preview) -> bool {
        preview.active && !self.paused && self.dismissed != Some(preview.stream)
    }
}

#[derive(Default)]
pub(super) struct Subscription {
    pub preview: Preview,
    watching: Option<(u16, u64)>,
    epoch: u64,
}

impl Subscription {
    pub fn status(&mut self, state: State, title: String, url: String) {
        let active = state == State::Active;
        self.preview.active = active;
        self.preview.title = label(&title, &url);
        if !active {
            self.preview.stream = self.preview.stream.wrapping_add(1);
            self.preview.frame = None;
        }
    }

    pub fn configure(&mut self, settings: Settings) -> Vec<Command> {
        self.preview.reload = settings.reload;
        let desired = settings
            .watching(&self.preview)
            .then_some((settings.dimension.clamp(320, 1920), settings.reload));
        if desired == self.watching {
            return Vec::new();
        }
        let previous = std::mem::replace(&mut self.watching, desired);
        let mut commands = Vec::new();
        if previous.is_some_and(|(_, reload)| desired.is_none_or(|(_, next)| reload != next)) {
            self.preview.frame = None;
            self.epoch = self.epoch.wrapping_add(1);
            commands.push(Command::Unwatch);
        }
        if let Some((dimension, _)) = desired {
            commands.push(Command::Watch { dimension });
        }
        commands
    }

    pub fn epoch(&self) -> Option<u64> {
        self.watching.map(|_| self.epoch)
    }

    pub fn accept(&mut self, epoch: u64, frame: Arc<RenderImage>) -> bool {
        if self.epoch() != Some(epoch) {
            return false;
        }
        self.preview.frame = Some(frame);
        true
    }

    pub fn disconnect(&mut self) {
        self.preview.active = false;
        self.preview.frame = None;
        self.watching = None;
        self.epoch = self.epoch.wrapping_add(1);
    }
}

fn label(title: &str, url: &str) -> String {
    let page = location::document(url).filter(location::shareable);
    if !url.is_empty() && page.is_none() {
        return "Browser".into();
    }
    let title = title.trim();
    if !title.is_empty() && !title.contains(char::is_control) && !privacy::sensitive(title) {
        return title.chars().take(160).collect();
    }
    page.map(|url| location::display(&url))
        .unwrap_or_else(|| "Browser".into())
}
