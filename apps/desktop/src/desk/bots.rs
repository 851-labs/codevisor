mod ancestry;
mod header;
mod pages;
mod sandboxes;
pub(super) use pages::Pages;
mod state;
pub(super) use sandboxes::Service as SandboxService;
mod transcripts;
pub(super) use transcripts::Transcripts;

use super::{
    Desk, Destination,
    fleet::{PeerAction, PeerTarget},
};
use crate::profile::Profile;
use desktop_bots::{BotEditorOptions, BotEvent, BotSidebar, BotsHome};
use desktop_core::{
    Client, ConnectionId,
    navigation::{Machine, Project, Workspace},
};
use gpui::{Context, Entity, Window, prelude::*};

pub(super) struct Bots {
    pub home: Entity<BotsHome>,
    pub sidebar: Entity<BotSidebar>,
}

pub(super) fn in_bot_sidebar(workspace: &Workspace, project: &Project) -> bool {
    project.is_bot && !workspace.is_archived
}

impl Desk {
    pub fn connected_client(&self) -> Client {
        self.client.clone()
    }

    pub(crate) fn bot_list(&self) -> Entity<BotSidebar> {
        self.bot_sidebar.clone()
    }

    pub(crate) fn accepts_bot_list(&self, connection: ConnectionId) -> bool {
        self.client.connection_id() == connection
            && !self.client.is_runner()
            && self.offline.is_none()
            && (!self.client.is_relayed() || self.participates_in_fleet())
    }

    pub(super) fn bot_sidebar(
        client: &Client,
        machine: &Machine,
        profile: &Entity<Profile>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<BotSidebar> {
        let dir = profile.read(cx).dir.clone();
        let sidebar = cx.new(|cx| BotSidebar::new_in_desk(client.clone(), &dir, &machine.id, cx));
        let owner = cx.weak_entity();
        sidebar.update(cx, |sidebar, cx| {
            sidebar.set_activation_guard(move |cx| {
                owner
                    .read_with(cx, |desk, cx| {
                        !desk.client.is_worktree_preview()
                            && desk.bots.is_some()
                            && desk.can_use_sidebar(cx)
                    })
                    .unwrap_or(false)
            });
            let routes = (!client.is_runner())
                .then(|| (machine.clone(), client.clone()))
                .into_iter()
                .collect();
            sidebar.set_routes(routes, cx)
        });
        if client.is_worktree_preview() {
            return sidebar;
        }
        cx.subscribe_in(&sidebar, w, |this, _, event, w, cx| {
            this.bot_event(event, w, cx)
        })
        .detach();
        cx.subscribe(
            &sidebar,
            |this, _, mark: &desktop_bots::BotAttentionChange, _| {
                this.update_manual_unread(mark.connection, &mark.session_id, mark.mark);
            },
        )
        .detach();
        cx.observe_in(&sidebar, w, |this, _, w, cx| {
            this.sync_bot_outboxes(cx);
            if this.bot_sources_changed(cx) {
                this.refresh_agent_sources(w, cx);
            }
            if this.visible && this.archived() {
                this.sync_archive_chat(w, cx);
            }
            if this.bots.is_some() && this.workspace().is_some() {
                if this.visible && !this.restoring_selection() {
                    this.visit_selection(cx);
                }
                this.remember_selection(cx);
            }
            cx.notify();
        })
        .detach();
        sidebar
    }

    pub(super) fn publish_bot_navigation(&mut self, cx: &mut Context<Self>) {
        if self.client.is_runner() {
            return;
        }
        self.bot_navigation = desktop_bots::BotNavigation::from_verified(
            self.client.connection_id(),
            &self.machine,
            &self.nav,
        );
        self.apply_bot_navigation(cx);
    }

    pub(super) fn apply_bot_navigation(&self, cx: &mut Context<Self>) {
        if let Some(update) = &self.bot_navigation {
            self.bot_sidebar
                .update(cx, |sidebar, cx| sidebar.apply_navigation(update, cx));
        }
    }

    pub(super) fn configure_bots(&self, cx: &mut Context<Self>) {
        let mut routes = Vec::new();
        if self.offline.is_none() {
            if !self.client.is_runner() {
                routes.push((self.machine.clone(), self.client.clone()));
            }
            if self.visible {
                for peer in &self.peers {
                    if let Some(desk) = peer.desk.upgrade()
                        && desk.read(cx).offline.is_none()
                        && let Some(client) = self.session_client(Some(&peer.machine.id))
                        && !client.is_runner()
                        && client.connection_id() == peer.connection
                    {
                        routes.push((peer.machine.clone(), client));
                    }
                }
            }
        }
        self.bot_sidebar.update(cx, |sidebar, cx| {
            sidebar.set_routes(routes, cx);
            if let Some(update) = &self.bot_navigation {
                sidebar.apply_navigation(update, cx);
            }
            if self.visible {
                for peer in &self.peers {
                    if let Some(desk) = peer.desk.upgrade()
                        && let Some(update) = desk.read(cx).bot_navigation.clone()
                    {
                        sidebar.apply_navigation(&update, cx);
                    }
                }
            }
        });
        self.apply_bot_options(cx);
    }

    pub(super) fn apply_bot_options(&self, cx: &mut Context<Self>) {
        use gpui_component::{WindowExt, notification::Notification};
        let desk = cx.weak_entity();
        let peers = self
            .launch_routes()
            .into_iter()
            .map(|route| (route.machine.id, route.client.connection_id()))
            .collect::<Vec<_>>();
        let mut options =
            BotEditorOptions::default().on_remote_session(move |machine, session, w, cx| {
                let opened = desk.update(cx, |desk, cx| {
                    peers
                        .iter()
                        .find(|(id, _)| id == machine)
                        .is_some_and(|(_, connection)| {
                            desk.open_bot_session(machine, *connection, session, w, cx)
                        })
                });
                if !matches!(opened, Ok(true)) {
                    w.push_notification(
                        Notification::success(
                            "Bot saved. Connect to its machine to open the conversation.",
                        ),
                        cx,
                    );
                }
            });
        if let Some(bridge) = self.bot_sandboxes.configure(self, cx) {
            options = options.with_sandboxes(bridge);
        }
        if let Some((harness, model)) = &self.state.preferred_model {
            options = options.with_preferred_model(harness, model);
        }
        self.bot_sidebar
            .update(cx, |sidebar, _| sidebar.set_editor_options(options));
    }

    pub(super) fn open_bot_session(
        &mut self,
        machine: &str,
        connection: ConnectionId,
        session: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if !self.visible
            || self.offline.is_some()
            || !self
                .session_client(Some(machine))
                .is_some_and(|client| client.connection_id() == connection)
        {
            return false;
        }
        if connection == self.client.connection_id() {
            self.select_bot(session, w, cx);
        } else if self
            .peer(connection)
            .is_some_and(|other| other.read(cx).offline.is_none())
        {
            self.send_to_peer(
                PeerTarget {
                    connection,
                    action: PeerAction::Bot(session.into()),
                },
                cx,
            );
        } else {
            return false;
        }
        true
    }

    pub(super) fn sync_bot_workspace(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(workspace) = self.workspace()
            && let Some(project) = self.nav.project(&workspace.project_id)
        {
            self.configure_mode(in_bot_sidebar(workspace, project), w, cx);
        }
        if let Some(bots) = &self.bots {
            let id = self.workspace().and_then(|ws| ws.main_session_id.clone());
            bots.sidebar
                .update(cx, |v, cx| v.set_selected_on(&self.machine.id, id, cx));
        }
    }

    pub(super) fn configure_mode(&mut self, bots: bool, _w: &mut Window, cx: &mut Context<Self>) {
        if self.bots.is_some() == bots {
            return;
        }
        if !bots {
            self.bot_sidebar.update(cx, |view, cx| {
                view.set_selected_on(&self.machine.id, None, cx)
            });
        }
        self.bots = bots.then(|| {
            let sidebar = self.bot_sidebar.clone();
            let home = cx.new(|cx| BotsHome::from_sidebar(sidebar.clone(), cx));
            Bots { home, sidebar }
        });
    }

    fn bot_event(&mut self, event: &BotEvent, w: &mut Window, cx: &mut Context<Self>) {
        match event {
            BotEvent::Changed(connection) => {
                if let Some(owner) = self.sidebar_desk(*connection, cx) {
                    owner.refresh();
                }
            }
            _ if !self.visible => (),
            BotEvent::OpenSession(id) => self.select_bot(id, w, cx),
            BotEvent::OpenMachineSession {
                machine_id,
                session_id,
                connection,
            } => {
                if !self.open_bot_session(machine_id, *connection, session_id, w, cx) {
                    self.notice = Some("Reconnect to this machine to open its bot.".into());
                    cx.notify();
                }
            }
            BotEvent::Home if self.bots.is_some() => self.navigate(None, w, cx),
            BotEvent::SwitchServer if self.bots.is_some() && self.can_use_sidebar(cx) => {
                self.perform(super::commands::Command::Connect, w, cx);
            }
            BotEvent::Home | BotEvent::SwitchServer => (),
        }
    }

    pub(super) fn refresh_bots(&self, cx: &mut Context<Self>) {
        self.bot_sidebar.update(cx, |v, cx| {
            v.refresh_machine(self.client.connection_id(), cx)
        });
        cx.emit(super::fleet::PeerUpdate::Bots);
    }
}
