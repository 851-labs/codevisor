mod art;
mod avatar;
mod conversation;
mod editor;
mod home;
mod mascot;
mod models;
mod projects;
mod search;
mod sheet;
mod sidebar;

use desktop_core::{Client, sections};
pub use editor::{
    BotSandboxFuture, BotSandboxGuest, BotSandboxProfile, BotSandboxRequest, BotSandboxReservation,
    BotSandboxes,
};
use gpui::{App, Window};
pub use home::BotsHome;
pub use sidebar::{
    BotAttentionChange, BotDestination, BotIdentity, BotListUpdate, BotMachine, BotNavigation,
    BotSidebar, ConnectBot, MachineFavorites, SandboxLink, SavedBots,
};
use std::collections::HashMap;

#[derive(Clone, Default)]
pub struct BotEditorOptions {
    settings: editor::BotEditorOptions,
    clients: HashMap<String, Client>,
}

impl BotEditorOptions {
    pub fn with_machine(mut self, machine_id: impl Into<String>, client: Client) -> Self {
        self.clients.insert(machine_id.into(), client);
        self
    }

    pub fn with_sandboxes(mut self, bridge: std::sync::Arc<dyn BotSandboxes>) -> Self {
        self.settings = self.settings.with_sandboxes(bridge);
        self
    }

    pub fn with_preferred_model(
        mut self,
        harness: impl Into<String>,
        model: impl Into<String>,
    ) -> Self {
        self.settings = self.settings.with_preferred_model(harness, model);
        self
    }

    pub fn on_remote_session(
        mut self,
        open: impl Fn(&str, &str, &mut Window, &mut App) + 'static,
    ) -> Self {
        self.settings = self.settings.on_remote_session(open);
        self
    }

    fn for_editor(&self, routed: bool) -> editor::BotEditorOptions {
        let mut settings = self.settings.clone();
        if !routed {
            for (id, client) in &self.clients {
                settings = settings.with_machine(id, client.clone());
            }
        }
        settings
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BotEvent {
    OpenSession(String),
    OpenMachineSession {
        machine_id: String,
        session_id: String,
        connection: desktop_core::ConnectionId,
    },
    Home,
    SwitchServer,
    Changed(desktop_core::ConnectionId),
}
