use super::Desk;
use crate::shell::Routes;
use desktop_machines::{MachinesPane, RemoteDestination};
use gpui::{Context, Entity, Window};

impl Desk {
    pub(crate) fn participates_in_fleet(&self) -> bool {
        self.owner.direct_origin().is_none()
            && self.routes.approved(self.machine_id(), &self.client)
    }

    pub(crate) fn approved_device(&self) -> Option<&str> {
        if !self.routes.approved(&self.machine.id, &self.client) {
            return None;
        }
        self.routes
            .devices
            .get(&self.client.connection_id())
            .map(String::as_str)
    }

    pub(super) fn sandbox_group(&self) -> Option<&desktop_machines::SandboxGroup> {
        if self.loading
            || self.offline.is_some()
            || !self.routes.approved(&self.machine.id, &self.client)
        {
            return None;
        }
        self.sandbox_group.as_ref()
    }

    pub(crate) fn set_sandbox_display(
        &mut self,
        group: Option<&desktop_machines::SandboxGroup>,
        suspended: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let changed = self.sandbox_suspended != suspended;
        if !changed && self.sandbox_group.as_ref() == group {
            return;
        }
        self.sandbox_group = group.cloned();
        if changed {
            self.sandbox_suspended = suspended;
            self.nav.set_sandbox_suspended(suspended);
            self.refresh_palette_activity(cx);
            if !self.loading && self.offline.is_none() {
                self.publish_bot_navigation(cx);
                self.refresh_agent_sources(w, cx);
            }
            cx.emit(super::fleet::PeerUpdate::Activity);
        } else {
            cx.emit(super::fleet::PeerUpdate::Sidebar);
        }
        cx.notify();
    }

    pub(crate) fn set_local_network(
        &mut self,
        network: desktop_ui::LocalNetwork,
        cx: &mut Context<Self>,
    ) {
        self.routes.network = network;
        if let Some(view) = self.machines_view.as_ref().and_then(|pane| pane.upgrade()) {
            view.update(cx, |pane, cx| pane.set_local_network(network, cx));
        }
    }

    pub(crate) fn refresh_machine_settings(&self, cx: &mut Context<Self>) {
        if let Some(view) = self.machines_view.as_ref().and_then(|pane| pane.upgrade()) {
            view.update(cx, |pane, cx| pane.refresh(cx));
        }
    }

    pub(crate) fn machines_changed(&self, cx: &mut Context<Self>) {
        for launcher in self.launchers() {
            launcher.update(cx, |view, cx| view.machines_changed(cx));
        }
        self.apply_bot_options(cx);
        self.refresh_machine_settings(cx);
    }

    pub fn set_routes(
        &mut self,
        routes: Routes,
        candidates: &[(
            desktop_core::ConnectionId,
            desktop_core::navigation::Machine,
            gpui::WeakEntity<Desk>,
        )],
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.peers.iter().any(|peer| {
            routes
                .lookup(&peer.machine.id)
                .is_none_or(|client| client.connection_id() != peer.connection)
        }) || routes
            .lookup(&self.machine.id)
            .is_none_or(|client| client.connection_id() != self.client.connection_id())
        {
            self.pending_session = None;
        }
        self.peers = candidates
            .iter()
            .filter_map(|(connection, machine, desk)| {
                let approved =
                    routes.resource_client(&self.machine.id, &self.client, Some(&machine.id))?;
                if approved.connection_id() != *connection
                    || self.client.connection_id() == *connection
                {
                    return None;
                }
                super::fleet::Peer::subscribe(*connection, machine, desk, w, cx)
            })
            .collect();
        if let Some(view) = self.settings_pane() {
            view.update(cx, |settings, cx| {
                routes.configure_settings(self, settings, cx)
            });
        }
        self.update_plugin_routes(routes, w, cx);
        for view in self.launchers() {
            self.configure_launcher(view, w, cx);
        }
        if let Some(view) = self.project_picker.as_ref().and_then(|weak| weak.upgrade())
            && self
                .overlay
                .as_ref()
                .is_some_and(|overlay| overlay.contains(&view))
        {
            view.update(cx, |picker, cx| {
                picker.set_routes(self.project_routes(), w, cx)
            });
        }
        self.configure_bots(cx);
        self.refresh_palette_activity(cx);
        if self.restoring_selection() {
            cx.notify();
        }
        self.refresh_agent_sources(w, cx);
        if let Some(view) = self.machines_view.as_ref().and_then(|pane| pane.upgrade()) {
            self.configure_machines(&view, cx);
        }
    }

    pub(super) fn configure_launcher(
        &self,
        view: &Entity<crate::launch::Launcher>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let endpoints = self.launch_routes();
        let alpha = self
            .profile
            .read(cx)
            .preferences
            .settings
            .alpha_updates_enabled;
        let cloud = self.cloud.clone().filter(|_| self.can_connect_draft());
        view.update(cx, |view, cx| {
            view.set_routes(endpoints, cloud, self.routes.account.clone(), alpha, w, cx)
        });
    }

    pub(crate) fn can_connect_draft(&self) -> bool {
        cfg!(feature = "relay")
            && self.routes.access.is_some()
            && self.routes.approved(self.machine_id(), &self.client)
    }

    pub(super) fn launch_routes(&self) -> Vec<crate::launch::Route> {
        std::iter::once(&self.machine)
            .chain(self.peers.iter().map(|p| &p.machine))
            .filter_map(|machine| {
                let client = self.session_client(Some(&machine.id))?;
                let device = self.routes.devices.get(&client.connection_id()).cloned();
                let scope = if client.connection_id() == self.client.connection_id() {
                    self.owner.pending_scope()
                } else {
                    self.peers
                        .iter()
                        .find(|peer| peer.connection == client.connection_id())?
                        .scope
                        .clone()
                };
                Some(crate::launch::Route {
                    scope,
                    machine: machine.clone(),
                    client,
                    device,
                })
            })
            .collect()
    }

    pub(super) fn project_routes(&self) -> Vec<(String, String, desktop_core::Client)> {
        self.launch_routes()
            .iter()
            .filter(|route| !route.client.is_runner())
            .map(crate::launch::Route::choice)
            .collect()
    }

    pub(super) fn configure_machines(
        &mut self,
        view: &Entity<MachinesPane>,
        cx: &mut Context<Self>,
    ) {
        let routes = self.routes.clone();
        view.update(cx, |pane, cx| {
            pane.set_remote_access(routes.access.clone(), cx);
            pane.set_local_client(
                if !self.client.is_remote() {
                    Some(self.client.clone())
                } else if routes.approved(self.machine_id(), &self.client) {
                    routes.local.clone()
                } else {
                    None
                },
                cx,
            );
            pane.set_local_network(routes.network, cx);
            pane.set_sandbox_hosts(Vec::new(), cx);
        });
        self.host_fetch = None;
        if routes.access.is_none() || routes.peers.is_empty() {
            return;
        }
        let current = view.read(cx).settings_connection();
        let weak = view.downgrade();
        self.host_fetch = Some(desktop_ui::run(
            cx,
            async move { Ok(routes.hosts(current).await) },
            move |_, result, cx| {
                if let (Some(view), Ok(hosts)) = (weak.upgrade(), result)
                    && view.read(cx).settings_connection() == current
                {
                    view.update(cx, |pane, cx| pane.set_sandbox_hosts(hosts, cx));
                }
            },
        ));
    }

    pub fn open_destination(
        &mut self,
        destination: RemoteDestination,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.cancel_selection();
        if self.loading {
            self.pending_destination = Some(destination);
            return;
        }
        if !self.visible {
            return;
        }
        self.dismiss(w, cx);
        match destination {
            RemoteDestination::Machine if self.client.is_runner() => {
                self.open_runner_home(w, cx);
            }
            RemoteDestination::Machine => {}
            RemoteDestination::DesktopSetup => self.desktop_setup(w, cx),
            RemoteDestination::Desktop | RemoteDestination::SandboxDesktop { .. } => {
                self.open_desktop(w, cx)
            }
            RemoteDestination::Workspace { workspace_id, .. } => {
                if self
                    .nav
                    .workspace(&workspace_id)
                    .is_some_and(|ws| !ws.is_archived)
                {
                    self.pick_workspace(&workspace_id, w, cx);
                } else if self.client.is_runner() && self.nav.workspaces.is_empty() {
                    self.open_runner_home(w, cx);
                } else {
                    self.notice =
                        Some("The requested workspace isn’t available on this machine.".into());
                }
            }
            RemoteDestination::Project { project_id, .. } => {
                if let Err(error) = self.new_project_chat(&project_id, w, cx) {
                    self.notice = Some(error.into());
                }
            }
        }
        cx.notify();
    }

    fn open_runner_home(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if let [ws] = self.nav.workspaces.as_slice()
            && !ws.is_archived
            && ws.server_id == self.machine.id
        {
            let id = ws.id.clone();
            self.pick_workspace(&id, w, cx);
        } else if self.nav.workspaces.is_empty() {
            self.get_started(w, cx);
        } else {
            self.notice = Some("Choose a workspace on this sandbox.".into());
        }
    }

    pub(super) fn sandbox_owner(&self, profile: &desktop_machines::SandboxGroup) -> bool {
        let connection = self.client.connection_id();
        !self.loading
            && self.offline.is_none()
            && self.cloud.is_some()
            && !self.client.is_runner()
            && profile.owner == Some(connection)
            && self.routes.approved(&self.machine.id, &self.client)
            && self.routes.devices.get(&connection) == Some(&profile.owner_device_id)
    }

    pub(super) fn open_sandbox_chat(
        &mut self,
        profile: &desktop_machines::SandboxGroup,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.sandbox_owner(profile)
            || !self
                .sidebar_desks(cx)
                .any(|desk| desk.sandbox_group() == Some(profile))
        {
            self.notice = Some("This sandbox profile is no longer available.".into());
            cx.notify();
            return;
        }
        self.get_started(w, cx);
        self.home
            .update(cx, |home, cx| home.choose_sandbox_group(profile, cx));
    }

    pub(super) fn new_project_chat(
        &mut self,
        project_id: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<(), &'static str> {
        let project = self
            .nav
            .project(project_id)
            .filter(|p| !p.is_bot)
            .ok_or("Project is unavailable on this machine")?;
        let selection = desktop_projects::Selection {
            id: project.id.clone(),
            name: project.name.clone(),
            new_worktree: !self.client.is_runner()
                && self
                    .profile
                    .read(cx)
                    .preferences
                    .project_choices
                    .saved_worktree(
                        &self.machine.id,
                        &project.id,
                        project.default_run_location.as_deref(),
                    ),
        };
        self.get_started(w, cx);
        self.home.update(cx, |home, cx| {
            home.choose_project(
                &self.machine.id,
                self.client.connection_id(),
                selection,
                None,
                cx,
            );
        });
        Ok(())
    }

    #[cfg(feature = "screen")]
    pub(super) fn configure_computer(
        &self,
        chat: &Entity<desktop_chat::ChatPane>,
        machine: &desktop_core::navigation::Machine,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        use super::fleet::{PeerAction, PeerTarget};
        use desktop_screen::ComputerPreviewEvent;
        let connection = chat.read(cx).connection_id();
        let local = self.routes.local.as_ref().and_then(|client| {
            self.routes
                .peers
                .iter()
                .find(|(_, peer)| peer.connection_id() == client.connection_id())
                .map(|(id, _)| id.as_str())
        });
        let Some(preview) = chat.update(cx, |pane, cx| {
            pane.configure_computer_preview(machine, local, w, cx)
        }) else {
            return;
        };
        let chat = chat.downgrade();
        cx.subscribe_in(&preview, w, move |desk, _, event, w, cx| {
            if matches!(event, ComputerPreviewEvent::OpenDesktop)
                && desk.visible
                && !desk.modal_open()
                && chat.upgrade().is_some_and(|chat| {
                    chat.read(cx).active_preview() == desktop_chat::ChatPreview::Computer
                })
            {
                if connection == desk.client.connection_id() {
                    desk.open_desktop(w, cx);
                } else {
                    desk.send_to_peer(
                        PeerTarget {
                            connection,
                            action: PeerAction::Desktop,
                        },
                        cx,
                    );
                }
            }
        })
        .detach();
    }

    #[cfg(not(feature = "screen"))]
    pub(super) fn open_desktop(&mut self, _: &mut Window, _: &mut Context<Self>) {
        self.notice = Some("This build was compiled without screen sharing.".into());
    }
}
