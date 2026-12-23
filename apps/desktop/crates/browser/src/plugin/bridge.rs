use super::Launch;
use crate::location;
use serde::Deserialize;
use serde_json::{Value, json};
use url::Url;

pub enum Message {
    Title(String),
    Open(Url),
    Session(String),
    Script(String),
    Teardown,
    Failed,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Payload {
    OpenLink {
        url: String,
    },
    OpenUrl {
        value: String,
    },
    SetTitle {
        value: String,
    },
    DisplayMode {
        #[serde(rename = "requestId")]
        request_id: Option<String>,
    },
    RequestTeardown,
    FrameFailed,
}

impl Launch {
    pub fn message(&self, source: &str, data: &str) -> Option<Message> {
        if data.len() > 32 * 1024 || !self.is_shell(&Url::parse(source).ok()?) {
            return None;
        }
        match serde_json::from_str::<Payload>(data).ok()? {
            Payload::OpenLink { url } | Payload::OpenUrl { value: url } => {
                if let Some(id) = Url::parse(&url).ok().as_ref().and_then(location::session) {
                    return Some(Message::Session(id));
                }
                self.external(&url).map(Message::Open)
            }
            Payload::SetTitle { value } => {
                let title = value.trim();
                if title.is_empty()
                    || title.contains(char::is_control)
                    || self.contains_secret(title)
                {
                    return None;
                }
                Some(Message::Title(title.chars().take(256).collect()))
            }
            Payload::DisplayMode { request_id } => Some(Message::Script(format!(
                r#"window.codevisorHost?.displayModeChanged("fullscreen", {})"#,
                json!(request_id)
            ))),
            Payload::FrameFailed => Some(Message::Failed),
            Payload::RequestTeardown => Some(Message::Teardown),
        }
    }

    pub fn install_script(&self, pane_id: &str, dark: bool, handler: &str) -> String {
        // No credentials in initialization scripts. The message handler also
        // verifies the actual document URL before accepting a request.
        let state = state(pane_id, dark);
        let origin = json!(self.url.origin().ascii_serialization());
        let handler = json!(handler);
        format!(
            "({})({origin},{handler},{state})",
            include_str!("bridge.js")
        )
    }
}

pub fn mode(dark: bool) -> &'static str {
    if dark { "dark" } else { "light" }
}

pub fn theme_script(pane_id: &str, dark: bool) -> String {
    let state = state(pane_id, dark);
    format!("window.__codevisorApplyTheme?.({state})")
}

fn state(pane_id: &str, dark: bool) -> Value {
    let color = |light: &'static str, night: &'static str| if dark { night } else { light };
    json!({
        "context": { "paneId": pane_id, "themeMode": mode(dark) },
        "themeVariables": {
            "--codevisor-bg": color("#ffffff", "#1e1e1e"),
            "--codevisor-bg-elevated": color("#f5f5f5", "#2a2a2a"),
            "--codevisor-fg": color("#1d1d1f", "#f5f5f7"),
            "--codevisor-fg-secondary": color("rgba(0,0,0,.55)", "rgba(255,255,255,.55)"),
            "--codevisor-fg-tertiary": color("rgba(0,0,0,.35)", "rgba(255,255,255,.35)"),
            "--codevisor-border": color("rgba(0,0,0,.2)", "rgba(255,255,255,.2)"),
            "--codevisor-separator": color("rgba(0,0,0,.12)", "rgba(255,255,255,.14)"),
            "--codevisor-accent": color("#007aff", "#0a84ff"),
            "--codevisor-status-ok": color("#047857", "#34d399"),
            "--codevisor-status-warn": color("#b45309", "#f59e0b"),
            "--codevisor-status-error": color("#be123c", "#fb7185"),
            "--codevisor-diff-added": color("#0dbe4e", "#5ecc71"),
            "--codevisor-diff-removed": color("#ff2e3f", "#ff6762"),
            "--codevisor-diff-added-bg": color("rgba(13,190,78,.12)", "rgba(94,204,113,.16)"),
            "--codevisor-diff-removed-bg": color("rgba(255,46,63,.12)", "rgba(255,103,98,.16)"),
            "--codevisor-font-family": "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif",
            "--codevisor-font-family-mono": "ui-monospace, 'SF Mono', Menlo, Consolas, monospace"
        }
    })
}
