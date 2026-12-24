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
use desktop_core::{Client, ConnectionId, navigation::Machine};
use gpui::{Context, Entity, Window, prelude::*};

pub(super) struct Bots {
    pub home: Entity<BotsHome>,
    pub sidebar: Entity<BotSidebar>,
    previous: Option<Destination>,
}

impl Desk {
    pub fn connected_client(&self) -> Client {
        self.client.clone()
    }

    pub(super) fn bot_sidebar(
        client: &Client,
        machine: &Machine,
        profile: &Entity<Profile>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<BotSidebar> {
        let dir = profile.read(cx).dir.clone();
        let sidebar =
            cx.new(|cx| BotSidebar::new_with_profile(client.clone(), &dir, &machine.id, w, cx));
        sidebar.update(cx, |sidebar, cx| {
            sidebar.set_routes(vec![(machine.clone(), client.clone())], cx)
        });
        cx.subscribe_in(&sidebar, w, |this, _, event, w, cx| {
            this.bot_event(event, w, cx)
        })
        .detach();
        cx.observe(&sidebar, |this, _, cx| {
            this.sync_bot_outboxes(cx);
            cx.notify();
        })
        .detach();
        sidebar
    }

    pub(super) fn configure_bots(&self, cx: &mut Context<Self>) {
        let mut routes = Vec::new();
        if self.offline.is_none() {
            routes.push((self.machine.clone(), self.client.clone()));
            if self.visible {
                for peer in &self.peers {
                    if let Some(desk) = peer.desk.upgrade()
                        && desk.read(cx).offline.is_none()
                        && let Some(client) = self.session_client(Some(&peer.machine.id))
                        && client.connection_id() == peer.connection
                    {
                        routes.push((peer.machine.clone(), client));
                    }
                }
            }
        }
        self.bot_sidebar
            .update(cx, |sidebar, cx| sidebar.set_routes(routes, cx));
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

    fn open_bot_session(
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
            self.pick_session(session, w, cx);
        } else if self
            .peer(connection)
            .is_some_and(|other| other.read(cx).offline.is_none())
        {
            self.send_to_peer(
                PeerTarget {
                    connection,
                    action: PeerAction::Session(session.into()),
                },
                cx,
            );
        } else {
            return false;
        }
        true
    }

    pub(super) fn switch_mode(&mut self, bots: bool, w: &mut Window, cx: &mut Context<Self>) {
        if self.bots.is_some() == bots {
            return;
        }
        let previous = self
            .bots
            .as_ref()
            .and_then(|b| b.previous.clone())
            .filter(|d| self.nav.pane(&d.pane).is_some());
        self.configure_mode(bots, w, cx);
        self.navigate(previous, w, cx);
    }

    pub(super) fn sync_bot_workspace(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(workspace) = self.workspace()
            && let Some(project) = self.nav.project(&workspace.project_id)
        {
            self.configure_mode(project.is_bot, w, cx);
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
        self.state.sidebar = true;
        self.bots = bots.then(|| {
            let sidebar = self.bot_sidebar.clone();
            let home = cx.new(|cx| BotsHome::from_sidebar(sidebar.clone(), cx));
            Bots {
                home,
                sidebar,
                previous: self.destination().filter(|d| {
                    self.nav
                        .workspace(&d.workspace)
                        .and_then(|ws| self.nav.project(&ws.project_id))
                        .is_some_and(|project| !project.is_bot)
                }),
            }
        });
    }

    fn bot_event(&mut self, event: &BotEvent, w: &mut Window, cx: &mut Context<Self>) {
        match event {
            BotEvent::Changed => {
                self.refresh();
                for peer in &self.peers {
                    if let Some(other) = peer.desk.upgrade() {
                        other.read(cx).refresh();
                    }
                }
            }
            _ if !self.visible => (),
            BotEvent::OpenSession(id) => self.pick_session(id, w, cx),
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
            BotEvent::Home => (),
        }
    }

    pub(super) fn refresh_bots(&self, cx: &mut Context<Self>) {
        self.bot_sidebar.update(cx, |v, cx| {
            v.refresh_machine(self.client.connection_id(), cx)
        });
        cx.emit(super::fleet::PeerUpdate::Bots);
    }
}
