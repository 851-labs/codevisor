use super::{Content, Desk, DeskEvent, fleet::PeerUpdate};
mod scene;
use crate::shell::Routes;
use desktop_chat::ManageHarnesses;
use desktop_core::{
    ConnectionId,
    sync::{self, HarnessNotice},
};
use desktop_machines::MachineEvent;
use desktop_settings::{SettingsPane, SettingsTab};
use gpui::{Context, Entity, Window};
pub(crate) use scene::{Event, Scene};

impl gpui::EventEmitter<HarnessNotice> for Desk {}

#[derive(Clone)]
pub(crate) enum Request {
    Open,
    Tab(SettingsTab),
    Project(String),
    Plugin {
        connection: ConnectionId,
        server: String,
    },
    Accounts {
        machine: String,
        harness: String,
    },
    Claude,
    DesktopSetup,
    Archive(desktop_machines::CloudArchive),
}

impl Routes {
    pub(super) fn configure_settings(
        &self,
        desk: &Desk,
        settings: &mut SettingsPane,
        cx: &mut Context<SettingsPane>,
    ) {
        settings.set_machine_routes(
            &desk.machine.name,
            self.settings_peers(desk.machine_id(), &desk.client),
            cx,
        );
        let local = if desk.client.is_remote() {
            self.local.clone()
        } else {
            Some(desk.client.clone())
        };
        settings.set_voice_client(local, cx);
    }
}

impl Desk {
    pub(crate) fn accepts_plugin_settings(&self, connection: ConnectionId) -> bool {
        self.client.connection_id() == connection
            && !self.client.is_runner()
            && !self.loading
            && self.offline.is_none()
    }

    pub(super) fn show_plugin_settings(
        &mut self,
        request: &desktop_browser::PluginSettings,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let connection = request.connection();
        if !self.visible
            || self.offline.is_some()
            || self.modal_open()
            || self.archived()
            || self.machine_for(connection).is_none()
        {
            return false;
        }
        self.show_settings(
            Request::Plugin {
                connection,
                server: request.server_id().to_owned(),
            },
            window,
            cx,
        );
        true
    }

    pub fn set_cloud(
        &mut self,
        access: Option<&crate::shell::CloudAccess>,
        cx: &mut Context<Self>,
    ) {
        self.cloud = access.map(|s| s.machines.clone());
        self.cloud_archives = Default::default();
        self.account_session = access.map(|s| s.settings.clone());
        if let Some(view) = self.machines_view.as_ref().and_then(|weak| weak.upgrade()) {
            view.update(cx, |v, cx| v.set_cloud_session(self.cloud.clone(), cx));
        }
        if let Some(view) = self.settings_pane() {
            view.update(cx, |v, cx| {
                v.set_cloud_session(self.account_session.clone(), cx)
            });
        }
        cx.notify();
    }

    pub fn restore_focus(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.focus_current(window, cx);
    }

    pub(super) fn settings_pane(&self) -> Option<Entity<SettingsPane>> {
        self.settings_view.as_ref()?.upgrade()
    }

    pub(super) fn connect_harness_settings<T: gpui::EventEmitter<ManageHarnesses> + 'static>(
        view: &gpui::Entity<T>,
        connection: impl Fn(&T) -> Option<ConnectionId> + 'static,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        cx.subscribe_in(
            view,
            window,
            move |this, view, event: &ManageHarnesses, window, cx| {
                if this.visible && !this.modal_open() {
                    this.manage_harnesses(
                        connection(view.read(cx)),
                        event.harness_id.as_deref(),
                        window,
                        cx,
                    );
                }
            },
        )
        .detach();
    }

    pub(super) fn manage_harnesses(
        &mut self,
        connection: Option<ConnectionId>,
        id: Option<&str>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let request = if let Some(harness) = id {
            let Some(machine) = connection.and_then(|key| self.machine_for(key)) else {
                return;
            };
            Request::Accounts {
                machine: machine.id.clone(),
                harness: harness.to_owned(),
            }
        } else {
            Request::Tab(SettingsTab::Harnesses)
        };
        self.show_settings(request, window, cx);
    }

    pub fn setup_settings(
        &mut self,
        tab: SettingsTab,
        sign_in: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.show_settings(
            if sign_in {
                Request::Claude
            } else {
                Request::Tab(tab)
            },
            w,
            cx,
        );
    }

    pub(super) fn refresh_features(&self, cx: &mut Context<Self>) {
        if self.client.is_runner() {
            return;
        }
        self.features
            .update(cx, |features, cx| features.refresh(cx));
    }

    pub(crate) fn connected_agents(&self, cx: &gpui::App) -> bool {
        self.features.read(cx).connected_agents()
    }

    pub(crate) fn harnesses_changed(&self, cx: &mut Context<Self>) {
        if self.client.is_runner() {
            return;
        }
        let id = self.client.connection_id();
        desktop_chat::model_picker::Catalog::expire(Some(id), cx);
        self.refresh_models_on(id, cx);
        cx.emit(PeerUpdate::Harnesses);
    }

    pub(super) fn refresh_models_on(&self, connection: ConnectionId, cx: &mut Context<Self>) {
        let side = self.views.values().filter_map(|view| match view {
            Content::New(launcher) => Some(launcher),
            _ => None,
        });
        for launcher in self.launchers().chain(side) {
            if launcher.read(cx).connection() == Some(connection) {
                launcher.update(cx, |launcher, cx| launcher.harnesses_changed(cx));
            }
        }
        for view in self.views.values() {
            if let Content::Chat(_, chat) = view
                && chat.read(cx).connection_id() == connection
            {
                chat.update(cx, |chat, cx| chat.harnesses_changed(cx));
            }
        }
    }

    pub(crate) fn refresh_updates(&mut self, cx: &mut Context<Self>) {
        if self.client.is_runner() {
            return;
        }
        let client = self.client.clone();
        let shown = self.state.shown_harness_notices.clone();
        let alpha = self
            .profile
            .read(cx)
            .preferences
            .settings
            .alpha_updates_enabled;
        self.update_fetch = Some(desktop_ui::run(
            cx,
            async move {
                let (updates, mut notices) =
                    desktop_settings::UpdateSummary::fetch(&client, alpha).await?;
                notices.retain(|notice| !shown.contains(&notice.id));
                if !notices.is_empty() {
                    client.verify_connection().await?;
                }
                Ok::<_, anyhow::Error>((updates, notices))
            },
            |this, result, cx| {
                this.update_fetch = None;
                let (updates, notices) = match result {
                    Ok(current) => current,
                    Err(error) => {
                        if sync::is_identity_mismatch(&error) {
                            cx.emit(DeskEvent::IdentityMismatch);
                        }
                        return;
                    }
                };
                for notice in notices {
                    cx.emit(notice);
                }
                if this.updates != updates {
                    this.updates = updates;
                    cx.notify();
                }
            },
        ));
    }

    pub(crate) fn accept_harness_notice(
        &mut self,
        notice: &HarnessNotice,
        cx: &mut Context<Self>,
    ) -> bool {
        if self.offline.is_some()
            || self.loading
            || self.client.is_runner()
            || !self.state.remember_harness_notice(&notice.id)
        {
            return false;
        }
        self.save(cx);
        true
    }

    pub(super) fn show_updates(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.setup_settings(SettingsTab::Updates, false, w, cx);
    }

    pub fn settings(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.show_settings(Request::Open, w, cx);
    }

    pub(super) fn show_settings(
        &mut self,
        request: Request,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.overlay.is_some() {
            self.dismiss(w, cx);
        }
        cx.emit(DeskEvent::Settings(request));
    }

    pub(super) fn machines(&mut self, sandboxes: bool, w: &mut Window, cx: &mut Context<Self>) {
        self.setup_settings(
            if sandboxes {
                SettingsTab::Sandboxes
            } else {
                SettingsTab::Machines
            },
            false,
            w,
            cx,
        );
    }

    pub(super) fn desktop_setup(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.show_settings(Request::DesktopSetup, w, cx);
    }

    pub(crate) fn machine_destination(
        &mut self,
        event: &MachineEvent,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            MachineEvent::OpenWorkspace(id) if self.nav.workspace(id).is_some() => {
                self.pick_workspace(id, w, cx)
            }
            MachineEvent::Desktop(id) if id == self.machine_id() => self.open_desktop(w, cx),
            MachineEvent::Desktop(_) => {
                self.notice = Some("Connect to that machine to open its desktop.".into());
                cx.notify();
            }
            _ => {}
        }
    }
}
