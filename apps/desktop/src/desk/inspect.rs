mod files;
pub(crate) use files::FileSource;
mod updates;
use super::{
    Desk,
    fleet::{PeerAction, PeerTarget},
    panes::Content,
    workspace::{Checkout, Tab},
};
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Pane, Workspace},
};
use desktop_inspector::{
    BotTranscriptEvent, ChildAgentEvent, Inspector, InspectorClients, InspectorEvent, InspectorTab,
    InspectorTarget,
};
use gpui::{Context, Entity, Window, prelude::*};

fn inspected_chat<'a>(
    nav: &'a Navigation,
    ws: &'a Workspace,
    current: Option<&'a Pane>,
) -> Option<&'a Pane> {
    current
        .filter(|pane| pane.workspace_id == ws.id && pane.session_id().is_some())
        .or_else(|| {
            nav.pane_for_session(ws.main_session_id.as_deref()?)
                .filter(|pane| pane.workspace_id == ws.id)
        })
        .or_else(|| {
            nav.panes_for(&ws.id)
                .find(|pane| pane.session_id().is_some())
        })
}

pub(super) struct Details {
    workspace: String,
    pub(super) connection: ConnectionId,
    pub(super) session: Option<String>,
    files: Option<FileSource>,
    agent: bool,
    changes: Option<Checkout>,
    pub(super) lightbox: bool,
    pub view: Entity<Inspector>,
}
impl Desk {
    pub(super) fn file_checkout(&self) -> Option<Checkout> {
        let ws = self.workspace()?;
        let selected = self
            .current()
            .filter(|pane| matches!(pane.pane_type.as_str(), "file" | "markdown" | "review"));
        let local = selected
            .or_else(|| inspected_chat(&self.nav, ws, self.current()))
            .filter(|pane| {
                pane.resource_server_id
                    .as_ref()
                    .is_none_or(|id| *id == self.machine.id)
            });
        Checkout::at(&self.nav, ws, local)
    }

    pub(super) fn update_inspector(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(ws) = self.workspace().filter(|ws| {
            !ws.is_archived
                && self
                    .panels
                    .visible(super::panels::Side::Inspector, &self.state)
        }) else {
            self.release_inspector(w, cx);
            self.sync_child_agents(None, w, cx);
            return;
        };
        let workspace = ws.id.clone();
        let chat = self
            .presented_agent()
            .or_else(|| inspected_chat(&self.nav, ws, self.current()));
        let owner = self.session_client(chat.and_then(|p| p.resource_server_id.as_deref()));
        let session = owner.as_ref().and_then(|_| {
            chat.and_then(Pane::session_id)
                .map(str::to_owned)
                .or_else(|| ws.main_session_id.clone())
        });
        let client = owner.unwrap_or_else(|| self.client.clone());
        let connection = client.connection_id();
        let agent = self.presented_agent().is_some();
        let files = self.inspector_files(cx);
        let changes = Checkout::workspace(&self.nav, ws);
        let active = self
            .current()
            .filter(|p| {
                p.provider_id == "codevisor" && matches!(p.pane_type.as_str(), "file" | "markdown")
            })
            .and_then(|p| p.resource_id.clone());
        let chat_active = self.current().and_then(Pane::session_id).is_some();
        let task_source = self.task_source(ws);
        let families = self.sync_child_agents(session.as_deref().map(|id| (connection, id)), w, cx);
        let update = |inspector: &mut Inspector, w: &mut Window, cx: &mut Context<Inspector>| {
            if agent {
                let source = self
                    .sidebar_desk(connection, cx)
                    .filter(|owner| !owner.loading && owner.offline.is_none())
                    .map(|owner| (&owner.machine, &owner.client, &owner.nav));
                if inspector.set_agent_place(source) {
                    cx.notify();
                }
            }
            inspector.set_task_source(task_source, cx);
            inspector.set_can_open_in_tab(self.bots.is_none(), cx);
            inspector.set_collapsed_sections(&self.state.inspector_collapsed, cx);
            inspector.set_desktop_machine(
                (cfg!(feature = "screen") && self.offline.is_none()).then_some(&self.machine),
                cx,
            );
            inspector.set_developer_mode(self.features.read(cx).developer_mode(), cx);
            let server = self.machine_for(connection).map_or("", |m| m.id.as_str());
            let nav = self
                .sidebar_desk(connection, cx)
                .filter(|host| !host.loading && host.offline.is_none())
                .map(|host| &host.nav);
            if inspector.update_agent_families(server, nav, &families) {
                inspector.agents_changed(cx);
            }
            inspector.set_chat_active(chat_active, self.state.inspector_tab, w, cx);
            inspector.set_active_file(active, cx);
        };
        if let Some(i) = self.inspector.as_ref().filter(|i| {
            i.workspace == workspace
                && i.session == session
                && i.files == files
                && i.agent == agent
                && i.changes == changes
                && i.connection == connection
        }) {
            i.view.update(cx, |v, cx| update(v, w, cx));
            return;
        }
        let previous = self
            .inspector
            .as_ref()
            .filter(|details| {
                files.is_some() && details.files == files && details.workspace == workspace
            })
            .map(|details| &details.view);
        let desk = cx.weak_entity();
        let route = Self::document_handler(&workspace, None, cx);
        let mut clients = InspectorClients::new(self.client.clone(), client.clone());
        if agent {
            clients = clients
                .with_files(client)
                .with_workspace_cwd(changes.as_ref().map(|c| c.root.clone()).unwrap_or_default());
        }
        let view = cx.new(|cx| {
            let inspector = Inspector::open(
                clients,
                InspectorTarget {
                    workspace_id: workspace.clone(),
                    session_id: session.clone(),
                    cwd: files
                        .as_ref()
                        .map(|source| source.root.clone())
                        .unwrap_or_default(),
                    tab: self.state.inspector_tab,
                },
                previous,
                w,
                cx,
            );
            let inspector = if agent {
                inspector.on_file_route(Self::agent_file_handler(desk, cx.weak_entity()))
            } else {
                inspector.on_file_route(route)
            };
            #[cfg(feature = "screen")]
            let inspector = {
                use desktop_screen::DesktopPreview;
                DesktopPreview::observe_availability(cx, Inspector::refresh_desktop_preview)
                    .detach();
                inspector.on_desktop_preview(|client, machine, cx| {
                    DesktopPreview::for_machine(client, machine, cx).map(Into::into)
                })
            };
            inspector
        });
        view.update(cx, |v, cx| update(v, w, cx));
        cx.subscribe(&view, |this, _, tab: &InspectorTab, cx| {
            if this.state.inspector_tab != *tab {
                this.state.inspector_tab = *tab;
                this.save(cx);
                cx.notify();
            }
        })
        .detach();
        cx.subscribe_in(
            &view,
            w,
            move |this, view, event: &InspectorEvent, w, cx| {
                if this.inspector.as_ref().is_some_and(|current| {
                    &current.view == view && current.connection == connection
                }) {
                    this.inspect_event(event, w, cx);
                }
            },
        )
        .detach();
        cx.subscribe_in(
            &view,
            w,
            move |this, view, event: &ChildAgentEvent, w, cx| {
                if this.inspector.as_ref().is_some_and(|current| {
                    &current.view == view && current.connection == connection
                }) {
                    if agent
                        && matches!(
                            &event.event,
                            InspectorEvent::OpenFile(_)
                                | InspectorEvent::OpenDiff(_)
                                | InspectorEvent::Insert(_)
                        )
                    {
                        this.agent_file_event(event.connection, &event.event, w, cx);
                    } else {
                        this.routed_inspector_event(event.connection, &event.event, w, cx);
                    }
                }
            },
        )
        .detach();
        cx.subscribe_in(
            &view,
            w,
            move |this, view, event: &BotTranscriptEvent, w, cx| {
                if this.inspector.as_ref().is_some_and(|current| {
                    &current.view == view
                        && current.connection == connection
                        && current.session.as_deref() == Some(event.session_id.as_str())
                }) && connection == this.client.connection_id()
                {
                    this.show_bot_transcript(event, w, cx);
                }
            },
        )
        .detach();
        self.release_inspector(w, cx);
        self.watch_inspector(&view, w, cx);
        self.inspector = Some(Details {
            lightbox: false,
            workspace,
            connection,
            session,
            agent,
            files,
            changes,
            view,
        });
    }
    pub(super) fn refresh_session_subscriptions(
        &self,
        connection: ConnectionId,
        session: Option<&str>,
        cx: &mut Context<Self>,
    ) {
        if let Some(details) = &self.inspector
            && details.connection == connection
            && let Some(active) = details.session.as_ref()
            && session.is_none_or(|id| active.eq_ignore_ascii_case(id))
        {
            details
                .view
                .update(cx, |view, cx| view.refresh_subscriptions(active, cx));
        }
    }

    pub(super) fn reveal_task(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some((session, tool)) = &self.pending_tool else {
            return;
        };
        let Some(Content::Chat(id, chat)) =
            self.current().and_then(|pane| self.views.get(&pane.id))
        else {
            return;
        };
        if id == session {
            chat.update(cx, |chat, cx| chat.reveal_tool(tool, window, cx));
            self.pending_tool = None;
        }
    }

    pub(super) fn routed_inspector_event(
        &mut self,
        connection: ConnectionId,
        event: &InspectorEvent,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let InspectorEvent::RenameWorkspace(id) = event {
            self.rename_workspace_on(connection, id, w, cx);
            return;
        }
        if let InspectorEvent::ArchiveWorkspace(id) = event {
            self.archive_workspace_on(connection, id, w, cx);
            return;
        }
        if let InspectorEvent::OpenSession(id) = event
            && self.route_bot_page(connection, id, w, cx)
        {
            return;
        }
        if let InspectorEvent::ShowInChat {
            session_id,
            tool_use_id,
        } = event
            && let Some(agent) = self.presented_agent()
            && agent.session_id() == Some(session_id)
            && self
                .session_client(agent.resource_server_id.as_deref())
                .is_some_and(|owner| owner.connection_id() == connection)
        {
            let id = agent.id.clone();
            self.select_pane(&id, w, cx);
            self.pending_tool = Some((session_id.clone(), tool_use_id.clone()));
            self.reveal_task(w, cx);
            return;
        }
        if let InspectorEvent::ShowInChat {
            session_id,
            tool_use_id,
        } = event
            && let Some(pane) = self
                .nav
                .panes
                .iter()
                .find(|pane| {
                    pane.session_id() == Some(session_id)
                        && self
                            .session_client(pane.resource_server_id.as_deref())
                            .is_some_and(|client| client.connection_id() == connection)
                })
                .cloned()
        {
            self.pending_tool = Some((session_id.clone(), tool_use_id.clone()));
            self.reveal_pane(&pane, None, w, cx);
            return;
        }
        if connection != self.client.connection_id() {
            let action = match event {
                InspectorEvent::OpenFile(path) => {
                    let Some(session) = self
                        .inspector
                        .as_ref()
                        .filter(|i| i.connection == connection)
                        .and_then(|i| i.session.clone())
                    else {
                        return;
                    };
                    PeerAction::Document {
                        session,
                        target: desktop_chat::OpenDocument {
                            path: path.clone(),
                            line: None,
                        },
                    }
                }
                _ => PeerAction::Inspector(event.clone()),
            };
            self.send_to_peer(PeerTarget { connection, action }, cx);
        } else {
            self.inspect_event(event, w, cx);
        }
    }

    pub(super) fn inspect_event(
        &mut self,
        event: &InspectorEvent,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            InspectorEvent::ComparisonFilesChanged => {
                if self.state.inspector_tab == InspectorTab::Files {
                    self.inspector_activity(cx);
                }
            }
            InspectorEvent::Changes(change) => {
                let Some(ws) = self.workspace() else {
                    return;
                };
                let Some(checkout) = self
                    .inspector
                    .as_ref()
                    .filter(|details| details.workspace == ws.id)
                    .and_then(|details| details.changes.clone())
                else {
                    return;
                };
                if Checkout::workspace(&self.nav, ws).as_ref() == Some(&checkout) {
                    self.open_workspace_change(checkout, change, w, cx);
                }
            }
            InspectorEvent::OpenFile(path) => self.open_document(path.clone(), w, cx),
            InspectorEvent::OpenDiff(path) => {
                if let Some(checkout) = self.file_checkout() {
                    self.open_review(checkout, Some(path.clone()), w, cx);
                }
            }
            InspectorEvent::OpenUrl(url) => {
                if let Some(link) = desktop_browser::BrowserLink::parse(url) {
                    if self.bots.is_some() || self.client.is_runner() {
                        cx.open_url(&link.into_address());
                    } else {
                        self.create(Tab::browser(Some(link)), None, w, cx)
                    }
                }
            }
            InspectorEvent::OpenSession(id) => self.pick_session(id, w, cx),
            InspectorEvent::RenameWorkspace(id) => self.rename_workspace(id, w, cx),
            InspectorEvent::ArchiveWorkspace(id) => {
                if self.nav.workspace(id).is_some_and(|ws| !ws.is_archived) {
                    self.change_archive(id.clone(), true, w, cx);
                }
            }
            InspectorEvent::ShowInChat {
                session_id,
                tool_use_id,
            } => {
                self.pending_tool = Some((session_id.clone(), tool_use_id.clone()));
                self.pick_session(session_id, w, cx);
            }
            InspectorEvent::Insert(text) => {
                if self.current().is_none_or(|p| p.pane_type != "chat")
                    && let Some(id) = self.workspace().and_then(|ws| ws.main_session_id.clone())
                {
                    self.pick_session(&id, w, cx);
                }
                match self.current().and_then(|p| self.views.get(&p.id)) {
                    Some(Content::Chat(_, v)) => {
                        v.update(cx, |v, cx| v.insert(text.clone(), w, cx))
                    }
                    Some(Content::New(v)) => v.update(cx, |v, cx| v.insert(text.clone(), w, cx)),
                    _ => self
                        .active_launcher()
                        .update(cx, |v, cx| v.insert(text.clone(), w, cx)),
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_core::navigation::Checkout;
    use serde_json::json;

    fn pane(id: &str, kind: &str, checkout: &str) -> Pane {
        serde_json::from_value(json!({
            "id":id, "title":"Tab", "workspaceId":"ws", "providerId":"codevisor",
            "resourceKind":"session","resourceId":id,"paneType":kind,"checkoutId":checkout,
            "revision":1,"createdAt":""
        }))
        .unwrap()
    }

    #[test]
    fn opening_a_file_preserves_the_chat_checkout_when_workspace_and_chat_directories_differ() {
        let ws: Workspace = serde_json::from_value(json!({
            "id":"ws","projectId":"project","name":"Example","serverId":"machine",
            "handle":"ws","createdAt":"","isArchived":false,"mainSessionId":"primary",
            "defaultCheckoutId":"default","rootDirectory":"/default"
        }))
        .unwrap();
        let nav = Navigation {
            panes: vec![
                pane("side", "chat", "branch"),
                pane("primary", "chat", "chat"),
                pane("doc", "file", "default"),
            ],
            checkouts: ["chat", "branch", "default"]
                .into_iter()
                .map(|id| Checkout {
                    id: id.into(),
                    path: format!("/{id}"),
                    ..Default::default()
                })
                .collect(),
            ..Default::default()
        };
        let root = |id| nav.directory(&ws, inspected_chat(&nav, &ws, nav.pane(id)));
        assert_eq!(root("primary"), Some("/chat"));
        assert_eq!(root("doc"), Some("/chat"));
        assert_eq!(root("side"), Some("/branch"));
        assert_eq!(root("missing"), Some("/chat"));
    }

    #[test]
    fn a_profile_written_before_inspector_tabs_defaults_to_info_without_losing_other_settings() {
        let mut state: crate::profile::ServerState =
            serde_json::from_value(json!({"inspector":true})).unwrap();
        assert!(state.inspector);
        assert_eq!(state.inspector_tab, InspectorTab::Info);
        state.inspector_tab = InspectorTab::Files;
        let saved: crate::profile::ServerState =
            serde_json::from_value(serde_json::to_value(state).unwrap()).unwrap();
        assert_eq!(saved.inspector_tab, InspectorTab::Files);
    }
}
