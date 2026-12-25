use super::Plugin;
use crate::{BrowserPane, BrowserRoute, Phase};
use gpui::{Context, Window};
use serde::Deserialize;
use serde_json::json;

pub(super) const MAX_HEIGHT: u16 = 720;

pub enum DisplayUpdate {
    Modes(Vec<PluginDisplayMode>),
    Height(f64),
    PrefersBorder(bool),
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum PluginDisplayMode {
    Inline,
    #[default]
    Fullscreen,
    Pip,
}

impl PluginDisplayMode {
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Inline => "inline",
            Self::Fullscreen => "fullscreen",
            Self::Pip => "pip",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PluginDisplay {
    pub mode: PluginDisplayMode,
    pub height: u16,
    pub prefers_border: Option<bool>,
    panes: bool,
    modes: Option<Vec<PluginDisplayMode>>,
}

impl Default for PluginDisplay {
    fn default() -> Self {
        Self {
            mode: PluginDisplayMode::Fullscreen,
            height: 240,
            prefers_border: None,
            panes: true,
            modes: None,
        }
    }
}

impl PluginDisplay {
    pub(crate) fn for_plugin(plugin: &Plugin) -> Option<Self> {
        let Plugin::App { mode, .. } = plugin else {
            return None;
        };
        Some(Self {
            mode: *mode,
            ..Default::default()
        })
    }

    pub(super) fn host_modes(&self, switchable: bool) -> super::HostModes {
        if !switchable {
            super::HostModes::Fixed
        } else if self.panes {
            super::HostModes::Workspace
        } else {
            super::HostModes::Conversation
        }
    }

    pub fn supports(&self, mode: PluginDisplayMode) -> bool {
        (self.panes || mode != PluginDisplayMode::Fullscreen)
            && self
                .modes
                .as_ref()
                .is_none_or(|modes| modes.contains(&mode))
    }

    pub(super) fn update(&mut self, update: DisplayUpdate) {
        match update {
            DisplayUpdate::Modes(modes) => self.modes = Some(modes),
            DisplayUpdate::Height(height) => {
                self.height = height.ceil().clamp(80., MAX_HEIGHT.into()) as u16
            }
            DisplayUpdate::PrefersBorder(value) => self.prefers_border = Some(value),
        }
    }

    fn request(&self, mode: PluginDisplayMode, accept: impl FnOnce() -> bool) -> PluginDisplayMode {
        if mode != self.mode
            && (mode == PluginDisplayMode::Inline || self.supports(mode))
            && accept()
        {
            mode
        } else {
            self.mode
        }
    }
}

impl BrowserPane {
    pub fn with_plugin_panes(mut self, enabled: bool) -> Self {
        if let Some(display) = &mut self.plugin_display {
            display.panes = enabled;
        }
        self
    }

    pub fn plugin_display(&self) -> Option<&PluginDisplay> {
        self.plugin_display.as_ref()
    }

    pub fn request_plugin_display(
        &mut self,
        mode: PluginDisplayMode,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.change_display(mode, None, window, cx);
    }

    pub(crate) fn change_display(
        &self,
        mode: PluginDisplayMode,
        request_id: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(Ok(Plugin::App { view, .. })) = &self.plugin else {
            if let Some(session) = &self.session {
                session
                    .view
                    .script(&reply(PluginDisplayMode::Fullscreen, request_id));
            }
            return;
        };
        let handler = self.handler.clone();
        let route = BrowserRoute::PluginDisplay {
            view_id: view.clone(),
            mode,
        };
        let revision = self.session_revision;
        let pane = cx.weak_entity();
        window.defer(cx, move |window, cx| {
            let Some(pane) = pane.upgrade() else { return };
            let active = |pane: &Self| {
                pane.session_revision == revision
                    && (matches!(pane.phase, Phase::Showing)
                        || mode == PluginDisplayMode::Inline
                            && matches!(pane.phase, Phase::Failed(_)))
            };
            let current = pane.read(cx);
            if !active(current) {
                return;
            }
            let Some(display) = current.plugin_display().cloned() else {
                return;
            };
            let actual = display.request(mode, || {
                handler.is_some_and(|handler| handler(&route, window, cx))
            });
            pane.update(cx, |pane, cx| {
                if !active(pane) {
                    return;
                }
                let Some(display) = &mut pane.plugin_display else {
                    return;
                };
                if actual != display.mode {
                    display.mode = actual;
                    cx.notify();
                }
                if matches!(pane.phase, Phase::Showing)
                    && let Some(session) = &pane.session
                {
                    session.view.script(&reply(display.mode, request_id));
                }
            });
        });
    }
}

fn reply(mode: PluginDisplayMode, request_id: Option<String>) -> String {
    format!(
        "window.codevisorHost?.displayModeChanged({}, {})",
        json!(mode.name()),
        json!(request_id)
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use PluginDisplayMode::*;

    #[test]
    fn conversation_apps_cannot_enable_unavailable_workspace_panes() {
        let mut display = PluginDisplay {
            mode: Inline,
            panes: false,
            ..Default::default()
        };
        assert_eq!(display.host_modes(false).names(Inline), "inline");
        assert_eq!(display.host_modes(true).names(Inline), "inline,pip");
        display.update(DisplayUpdate::Modes(vec![Inline, Pip, Fullscreen]));
        assert!(!display.supports(Fullscreen));
        assert_eq!(
            display.request(Fullscreen, || panic!("tabless chat")),
            Inline
        );
        assert_eq!(display.request(Pip, || true), Pip);
        display.mode = Pip;
        assert_eq!(display.request(Fullscreen, || panic!("still tabless")), Pip);
        assert_eq!(display.request(Inline, || true), Inline);
        display.panes = true;
        assert_eq!(display.host_modes(true).names(Pip), "inline,fullscreen,pip");
        assert_eq!(display.request(Fullscreen, || true), Fullscreen);
    }

    #[test]
    fn settling_a_display_request_requires_an_available_mode_and_a_willing_host() {
        let mut display = PluginDisplay::default();
        assert_eq!(
            display.request(Fullscreen, || panic!("already in tab")),
            Fullscreen
        );
        assert_eq!(display.request(Pip, || false), Fullscreen);
        assert_eq!(display.request(Pip, || true), Pip);
        display.update(DisplayUpdate::Modes(vec![Inline, Fullscreen]));
        assert_eq!(display.request(Pip, || panic!("unsupported")), Fullscreen);
        assert_eq!(display.request(Inline, || true), Inline);
        display.mode = Pip;
        display.update(DisplayUpdate::Modes(vec![Pip]));
        assert_eq!(display.request(Inline, || true), Inline);
    }
}
