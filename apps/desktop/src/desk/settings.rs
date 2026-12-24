use super::{Desk, DeskEvent};
mod scene;
use crate::shell::Routes;
use desktop_chat::ManageHarnesses;
use desktop_core::ConnectionId;
use desktop_machines::MachineEvent;
use desktop_settings::{SettingsPane, SettingsTab};
use gpui::{Context, Entity, Window};
pub(crate) use scene::{Event, Scene};

#[derive(Clone)]
pub(crate) enum Request {
    Open,
    Tab(SettingsTab),
    Project(String),
    Accounts { machine: String, harness: String },
    Claude,
    DesktopSetup,
}

impl Routes {
    pub(super) fn configure_settings(
        &self,
        desk: &Desk,
        settings: &mut SettingsPane,
        cx: &mut Context<SettingsPane>,
    ) {
        settings.set_machine_routes(self.settings_peers(desk.machine_id(), &desk.client), cx);
        let local = if desk.client.is_remote() {
            self.local.clone()
        } else {
            Some(desk.client.clone())
        };
        settings.set_voice_client(local, cx);
    }
}

impl Desk {
    pub fn set_cloud(
        &mut self,
        access: Option<&crate::shell::CloudAccess>,
        cx: &mut Context<Self>,
    ) {
        self.cloud = access.map(|s| s.machines.clone());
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

    pub(crate) fn refresh_updates(&mut self, cx: &mut Context<Self>) {
        if self.client.is_runner() {
            return;
        }
        let client = self.client.clone();
        let alpha = self
            .profile
            .read(cx)
            .preferences
            .settings
            .alpha_updates_enabled;
        self.update_fetch = Some(desktop_ui::run(
            cx,
            async move { desktop_settings::UpdateSummary::fetch(&client, alpha).await },
            |this, result, cx| {
                this.update_fetch = None;
                if let Ok(updates) = result
                    && this.updates != updates
                {
                    this.updates = updates;
                    cx.notify();
                }
            },
        ));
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
