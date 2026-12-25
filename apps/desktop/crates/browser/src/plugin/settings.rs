use super::{Plugin, PluginAppResource};
use crate::{BrowserPane, BrowserRoute, Phase, pip::control};
use desktop_core::{Client, ConnectionId, navigation::Pane};
use desktop_ui::{Activate, row};
use gpui::{AnyElement, Context, prelude::*};
use gpui_kit_assets::IconName;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PluginSettings {
    connection: ConnectionId,
    server: String,
    source: Source,
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Source {
    App(String),
    Pane(String),
}

impl PluginSettings {
    fn new(client: &Client, plugin: &Plugin) -> Option<Self> {
        if client.is_runner() {
            return None;
        }
        let (server, source) = match plugin {
            Plugin::Pane { server, kind, .. } => (server, Source::Pane(kind.clone())),
            Plugin::App { view, server, .. } => (server.as_ref()?, Source::App(view.clone())),
        };
        Some(Self {
            connection: client.connection_id(),
            server: server.clone(),
            source,
        })
    }

    pub(super) fn from_tab(client: &Client, pane: &Pane) -> Option<Self> {
        Self::new(client, &Plugin::from_tab(pane, None).ok()?)
    }

    pub fn connection(&self) -> ConnectionId {
        self.connection
    }

    pub fn server_id(&self) -> &str {
        &self.server
    }

    pub fn matches_tab(&self, client: &Client, pane: &Pane) -> bool {
        Self::from_tab(client, pane).as_ref() == Some(self)
    }

    pub fn matches_app(&self, app: &PluginAppResource, connection: ConnectionId) -> bool {
        self.connection == connection
            && self.server == app.server_id
            && matches!(&self.source, Source::App(view) if view == &app.view_id)
    }
}

impl BrowserPane {
    pub(crate) fn can_open_plugin_settings(&self) -> bool {
        !self.covered && self.visibility.visible() && !matches!(self.phase, Phase::Closed)
    }

    pub fn plugin_controls(&self, cx: &Context<Self>) -> Option<AnyElement> {
        if self.plugin_display().is_some() {
            return None;
        }
        let button = self.plugin_settings_button(cx)?;
        Some(
            row()
                .map(desktop_ui::titlebar_control)
                .child(button)
                .into_any_element(),
        )
    }

    pub(super) fn plugin_settings_button(&self, cx: &Context<Self>) -> Option<AnyElement> {
        if self.handler.is_none() || matches!(self.phase, Phase::Closed) {
            return None;
        }
        let target = PluginSettings::new(&self.client, self.plugin.as_ref()?.as_ref().ok()?)?;
        Some(
            control("Plugin Settings", IconName::Settings, cx)
                .focusable()
                .tab_index(0)
                .on_activate(cx.listener(move |pane, _, w, cx| {
                    if pane.can_open_plugin_settings() {
                        pane.route(BrowserRoute::PluginSettings(target.clone()), w, cx);
                    }
                }))
                .into_any_element(),
        )
    }
}
