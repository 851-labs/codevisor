use super::{Content, Desk, DeskEvent, LaunchEvent, Launcher, Profile, ServerState, fleet};
use crate::launch::Origin;
use desktop_core::Client;
use gpui::{AppContext, Context, Entity, Window};

impl Desk {
    pub(super) fn launcher(
        client: Client,
        owner: &crate::profile::sidebar::Owner,
        profile: &Entity<Profile>,
        state: &ServerState,
        source: impl Into<Origin>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<Launcher> {
        let launcher =
            cx.new(|cx| Launcher::new(client, owner, profile, state, source.into(), window, cx));
        cx.observe(&launcher, |desk, view, cx| desk.update_launch(&view, cx))
            .detach();
        Self::connect_harness_settings(&launcher, Launcher::connection, window, cx);
        cx.subscribe(
            &launcher,
            |desk, launcher, event: &crate::launch::Promoted, cx| {
                let pane = &event.0;
                if matches!(desk.views.get(&pane.id), Some(Content::New(view)) if view == &launcher)
                    && launcher.read(cx).pending_session() == pane.session_id()
                {
                    desk.refresh();
                }
            },
        )
        .detach();
        cx.subscribe_in(&launcher, window, Self::launcher_event)
            .detach();
        launcher
    }

    fn remember_model(
        &mut self,
        source: &Entity<Launcher>,
        key: &(String, String),
        cx: &mut Context<Self>,
    ) {
        if source != &self.home {
            self.home.update(cx, |home, cx| {
                home.inherit_model(self.client.connection_id(), key, cx);
            });
        }
        if self.state.preferred_model.as_ref() != Some(key) {
            self.state.preferred_model = Some(key.clone());
            self.apply_bot_options(cx);
            self.save(cx);
        }
    }

    fn launcher_event(
        &mut self,
        launcher: &Entity<Launcher>,
        event: &LaunchEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            LaunchEvent::RecoverDraft => self.review_legacy_draft(launcher, window, cx),
            LaunchEvent::Started(id) => self.started_launch(launcher, *id, window, cx),
            LaunchEvent::OpenExisting { pane, session } => {
                if !matches!(self.views.get(pane),Some(Content::New(view)) if view==launcher)
                    || !self
                        .nav
                        .pane(pane)
                        .and_then(|p| p.session_id())
                        .is_some_and(|id| id.eq_ignore_ascii_case(session))
                {
                    return;
                }
                self.views.remove(pane);
                self.sent_sessions.insert(session.clone());
                let focus = self.visible && self.current().is_some_and(|p| p.id == *pane);
                if focus {
                    self.notice = Some(
                        "This chat started on another client. Your draft is still here.".into(),
                    );
                }
                self.show(focus, window, cx);
                self.refresh();
            }
            LaunchEvent::Failed | LaunchEvent::RecheckSideChat => {
                if self
                    .views
                    .values()
                    .any(|view| matches!(view, Content::New(v) if v==launcher))
                {
                    self.refresh();
                }
                if matches!(event, LaunchEvent::Failed)
                    && self.visible
                    && !self.modal_open()
                    && self.active_launcher() == launcher
                {
                    self.focus_current(window, cx);
                }
            }
            LaunchEvent::Edited => {
                if launcher == &self.home
                    && self.visible
                    && self.selected_launch().is_none()
                    && self.workspace().is_none()
                    && self.bots.is_none()
                {
                    self.pending = None;
                    self.home_edited(cx);
                }
            }
            LaunchEvent::Sent(pane, connection) => {
                if self.completed_launch(launcher, pane, *connection, window, cx) {
                    return;
                }
                if *connection != self.client.connection_id() {
                    if launcher == &self.home {
                        self.send_to_peer(
                            fleet::PeerTarget {
                                connection: *connection,
                                action: fleet::PeerAction::Sent(pane.clone()),
                            },
                            cx,
                        );
                    }
                    return;
                }
                if launcher != &self.home {
                    if !matches!(self.views.get(&pane.id), Some(Content::New(view)) if view == launcher)
                    {
                        return;
                    }
                    self.views.remove(&pane.id);
                    if !self.visible
                        || self.pending.is_some()
                        || self.current().is_none_or(|active| active.id != pane.id)
                    {
                        self.accept_background_chat(pane);
                        return;
                    }
                }
                self.reveal_sent(pane, window, cx);
            }
            LaunchEvent::Destination(value) => {
                if launcher == &self.home
                    && self.state.new_chat_destination.as_ref() != value.as_deref()
                {
                    self.state.new_chat_destination = value.as_deref().cloned();
                    self.save(cx);
                }
            }
            LaunchEvent::Preferred(connection, key) => {
                if launcher.read(cx).connection() != Some(*connection) {
                    return;
                }
                if *connection == self.client.connection_id() {
                    self.remember_model(launcher, key, cx);
                } else if let Some(peer) = self.peer(*connection) {
                    peer.update(cx, |peer, cx| peer.remember_model(launcher, key, cx));
                }
            }
            LaunchEvent::Settings => {
                self.manage_harnesses(launcher.read(cx).connection(), None, window, cx)
            }
            LaunchEvent::ManageProjects(project) => {
                if let Some(connection) = launcher.read(cx).connection()
                    && connection != self.client.connection_id()
                {
                    self.send_to_peer(
                        fleet::PeerTarget {
                            connection,
                            action: fleet::PeerAction::Projects(project.clone()),
                        },
                        cx,
                    );
                } else {
                    self.manage_projects(project.as_deref(), window, cx);
                }
            }
            LaunchEvent::Account => cx.emit(DeskEvent::Account),
            LaunchEvent::Machines { sandboxes } => self.machines(*sandboxes, window, cx),
            LaunchEvent::Connect { device, .. } if !self.visible => {
                launcher.update(cx, |view, cx| {
                    view.connection_failed(
                        device,
                        "Return to this draft and retry to connect the sandbox.",
                        cx,
                    )
                });
            }
            LaunchEvent::Connect { device, sandbox } => cx.emit(DeskEvent::LaunchConnection {
                device: device.clone(),
                sandbox: sandbox.clone(),
            }),
            LaunchEvent::CheckoutReady(connection, previous) => {
                if launcher == &self.home
                    || launcher != self.active_launcher()
                    || !self.visible
                    || launcher.read(cx).connection() != Some(*connection)
                {
                    return;
                }
                let destinations = self
                    .peer(*connection)
                    .filter(|peer| !peer.read(cx).visible)
                    .map(|peer| peer.read(cx).home.clone());
                for home in std::iter::once(self.home.clone()).chain(destinations) {
                    home.update(cx, |home, cx| {
                        home.inherit_checkout(*connection, previous.as_ref(), cx);
                    });
                }
            }
            LaunchEvent::AddProject(machine) => self.add_project_on(machine, window, cx),
        }
    }
}
