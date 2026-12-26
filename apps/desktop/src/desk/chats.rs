mod host;
mod idle;
mod restore;
pub(super) use idle::schedule as trim_idle;

use super::fleet::{PeerAction, PeerTarget};
use super::{Content, Desk, Pane, Workspace};
use crate::launch::Existing;
use desktop_chat::{ChatEvent, ChatPane, OpenDocument};
use desktop_core::navigation::Session;
use gpui::{App, AppContext, Context, Window};

fn unstarted(session: &Session, sent: bool, bot: bool) -> bool {
    !sent
        && !bot
        && session.agent_session_id.as_deref() == Some("")
        && Existing::may_be_empty(session)
}

pub(super) fn started(
    nav: &desktop_core::navigation::Navigation,
    server: &str,
    pane: &Pane,
) -> bool {
    nav.workspace(&pane.workspace_id)
        .and_then(|ws| crate::drafts::local_session(nav, server, pane, ws))
        .is_some_and(|session| !unstarted(session, false, false))
}

impl Desk {
    pub(super) fn thread(&self, cx: &App) -> Option<gpui::Entity<ChatPane>> {
        if self.archived() {
            return None;
        }
        let pane = if self.bots.is_some() {
            self.main_pane()?
        } else {
            self.current()?
        };
        match self.views.get(&pane.id)? {
            Content::Chat(_, view) if view.read(cx).has_open_bot_thread(cx) => Some(view.clone()),
            _ => None,
        }
    }

    pub(crate) fn resume_plugin_sign_in(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some((source, request)) = self.plugin_sign_in.take() else {
            return false;
        };
        if !self.visible
            || self.account_session.is_none()
            || self.archived()
            || self.offline.is_some()
            || !self
                .layout()
                .and_then(crate::layout::Layout::active)
                .is_some_and(|tab| tab.contains(&source))
        {
            return false;
        }
        let Some(Content::Chat(_, chat)) = self.views.get(&source) else {
            return false;
        };
        self.machine_for(chat.read(cx).connection_id()).is_some()
            && chat.update(cx, |pane, cx| {
                pane.resume_plugin_after_cloud_sign_in(request, window, cx)
            })
    }

    pub(super) fn chat_view(
        &self,
        pane: &Pane,
        session: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Content> {
        let client = self.session_client(pane.resource_server_id.as_deref())?;
        let connection = client.connection_id();
        let owner = self.machine_for(connection)?;
        let (identity, installation) = if connection == self.client.connection_id() {
            (&self.owner, &self.installation)
        } else {
            let peer = self.peer(connection)?.read(cx);
            (&peer.owner, &peer.installation)
        };
        let storage = identity.chat_storage();
        let machine = identity.draft_key();
        let attachment_scope = crate::drafts::attachment_scope(installation, session);
        let instance = client.machine_scope(owner);
        let desk = cx.weak_entity();
        let source = pane.id.clone();
        let chat = cx.new(|cx| {
            let key = cx.entity_id();
            ChatPane::new(client, session.into(), window, cx).on_plugin_app(
                move |resource, w, cx| {
                    desk.update(cx, |desk, cx| {
                        desk.open_plugin_app(&source, key, resource, w, cx)
                    })
                    .unwrap_or(false)
                },
            )
        });
        self.configure_chat(&chat, window, cx);
        Self::connect_file_editor(&chat, &pane.id, cx);
        let state = self.bot_state_on(connection, session, cx);
        #[cfg(feature = "voice")]
        let local = (connection == self.client.connection_id()).then(|| cx.weak_entity());
        chat.update(cx, |chat, chat_cx| {
            #[cfg(feature = "voice")]
            if let Some(desk) = local {
                Self::bind_call_notice(chat, desk);
            }
            chat.set_bot_state(state, window, chat_cx);
        });
        let drafts = self.profile.read(cx).drafts.clone();
        if connection == self.client.connection_id()
            && let Some(ws) = self.nav.workspace(&pane.workspace_id)
            && let Some(current) =
                crate::drafts::local_session(&self.nav, &self.machine.id, pane, ws)
            && current.id.eq_ignore_ascii_case(session)
        {
            drafts.continue_side(
                &crate::drafts::side_storage(&self.owner, &ws.id),
                &pane.id,
                &storage,
                session,
                &attachment_scope,
            );
        }
        chat.update(cx, |view, _| {
            view.set_attachment_store(drafts.attachment_store(attachment_scope));
        });
        if let Some(instance) = instance {
            let pending = drafts.outbox(&storage, &instance, session);
            let store = drafts.clone();
            let host = storage.clone();
            let id = session.to_owned();
            chat.update(cx, |chat, cx| {
                chat.bind_outbox(
                    &machine,
                    pending,
                    move |saved| store.save_outbox(&host, &instance, &id, saved),
                    cx,
                )
            });
        }
        let session_key = session.to_owned();
        if let Some(saved) = drafts.chat(&storage, session) {
            chat.update(cx, |view, cx| view.restore_draft(saved, window, cx));
        }
        Self::connect_harness_settings(&chat, |pane| Some(pane.connection_id()), window, cx);
        Self::watch_transcript(&chat, &pane.id, window, cx);
        let source = pane.id.clone();
        cx.subscribe_in(&chat, window, move |this, chat, request:&desktop_browser::PluginSettings, window, cx| {
            if matches!(this.views.get(&source), Some(Content::Chat(_, current)) if current == chat)
                && (this.layout().and_then(crate::layout::Layout::active).is_some_and(|tab| tab.contains(&source))
                    || this.presented_agent().is_some_and(|p| p.id==source)) {
                this.show_plugin_settings(request,window,cx);
            }
        }).detach();
        let source = pane.id.clone();
        cx.subscribe_in(&chat, window, move |this, chat, request:&desktop_chat::PluginCloudSignInRequested, window, cx| {
            if !this.visible || this.modal_open() || this.archived() || this.offline.is_some()
                || !matches!(this.views.get(&source), Some(Content::Chat(_, current)) if current == chat)
                || !this.layout().and_then(crate::layout::Layout::active).is_some_and(|tab|tab.contains(&source))
                || this.machine_for(connection).is_none() {return;}
            this.plugin_sign_in = Some((source.clone(),*request));
            if this.account_session.is_some() {
                this.resume_plugin_sign_in(window,cx);
            } else {
                cx.emit(super::DeskEvent::Account);
            }
        }).detach();
        let source = pane.id.clone();
        cx.subscribe_in(&chat, window, move |this, chat, event: &ChatEvent, window, cx| {
            if !matches!(this.views.get(&source), Some(Content::Chat(_, current)) if current == chat) {
                return;
            }
            if let ChatEvent::DraftChanged(saved) = event {
                drafts.save_chat(&storage, &session_key, saved);
                return;
            }
            if matches!(event, ChatEvent::SetupChanged) {
                cx.emit(super::fleet::PeerUpdate::Sidebar);
                cx.notify();
                return;
            }
            if this.bot_pages.pane(&source).is_some() {
                let link=match event {
                    ChatEvent::OpenDocument(target) => Some(target.clone()),
                    ChatEvent::OpenFile(path) => Some(OpenDocument {path:path.clone(),line:None}),
                    _ => None,
                };
                if let Some(link)=link {
                    if this.visible && !this.modal_open() && this.presented_agent().is_some_and(|p|p.id==source){
                        this.preview_session_document(connection,&session_key,&link,window,cx);
                    }
                    return;
                }
            }
            if let ChatEvent::OpenSession(id) = event && this.route_bot_page(connection,id,window,cx) { return; }
            if connection != this.client.connection_id() {
                let action = match event {
                    ChatEvent::OpenSession(id) => PeerAction::Session(id.clone()),
                    ChatEvent::OpenFile(path) => PeerAction::Document {
                        session: session_key.clone(),
                        target: OpenDocument { path:path.clone(), line:None }
                    },
                    ChatEvent::OpenDocument(target) => PeerAction::Document {
                        session: session_key.clone(), target: target.clone(),
                    },
                    ChatEvent::Changed => {
                        if let Some(desk) = this.peer(connection) {
                            desk.read(cx).refresh();
                        }
                        return;
                    }
                    ChatEvent::ThreadChanged => {this.show(false,window,cx);return;}
                    ChatEvent::DraftChanged(_) | ChatEvent::SetupChanged => return,
                };
                this.send_to_peer(PeerTarget { connection, action }, cx);
                return;
            }
            match event {
                ChatEvent::Changed => this.refresh(),
                ChatEvent::OpenSession(id) => this.pick_session(id, window, cx),
                ChatEvent::OpenFile(path) => this.open_document(path.clone(), window, cx),
                ChatEvent::OpenDocument(target) => this.open_chat_document(&session_key, target, window, cx),
                ChatEvent::ThreadChanged => this.show(false, window, cx),
                ChatEvent::DraftChanged(_) | ChatEvent::SetupChanged => {}
            }
        }).detach();
        idle::watch(&pane.id, &chat, cx);
        Some(Content::Chat(session.into(), chat))
    }

    pub(super) fn prepare_side_chat(&self, pane: &Pane, workspace: &Workspace, cx: &App) -> bool {
        if self.client.is_runner()
            || pane.provider_id != "codevisor"
            || pane.pane_type != "chat"
            || pane
                .resource_server_id
                .as_ref()
                .is_some_and(|id| *id != self.machine.id)
        {
            return false;
        }
        let Some(id) = pane.session_id() else {
            return pane.resource_id.is_none() && pane.resource_kind.is_none();
        };
        let store = &self.profile.read(cx).drafts;
        let chats = self.owner.chat_storage();
        if self.pending_at(&workspace.id, Some(id), cx).is_some()
            || store.has_outbox(&chats, self.machine.machine_id.as_deref(), id)
        {
            return false;
        }
        let key = crate::drafts::side_storage(&self.owner, &workspace.id);
        if let Some(session) =
            crate::drafts::local_session(&self.nav, &self.machine.id, pane, workspace)
        {
            store.restore_side(&key, &chats, pane, session, &self.nav);
        }
        let saved = store.launcher(&key, Some(&pane.id));
        if let Some(saved) = saved.as_ref() {
            if !saved.is_reserved_for(id) {
                return false;
            }
            if saved.delivery_pending() {
                return true;
            }
        }
        let bot = self
            .nav
            .project(&workspace.project_id)
            .is_some_and(|p| p.is_bot);
        self.nav.session(id).map_or_else(
            || saved.is_some(),
            |session| {
                unstarted(session, self.sent_sessions.contains(id), bot)
                    && store.chat(&chats, id).is_none()
            },
        )
    }

    pub(super) fn new_chat_view(
        &self,
        pane: &Pane,
        workspace: &Workspace,
        cwd: Option<String>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Content> {
        let existing = Existing {
            workspace: workspace.id.clone(),
            project: workspace.project_id.clone(),
            pane: pane.id.clone(),
            worktree: self
                .nav
                .main_session(workspace)
                .and_then(|s| s.worktree_name.clone()),
        };
        let launcher = Self::launcher(
            self.client.clone(),
            &self.owner,
            &self.profile,
            &self.state,
            Some(existing),
            window,
            cx,
        );
        let accepted = launcher.update(cx, |view, cx| {
            if let Some(cwd) = cwd {
                view.set_pane_cwd(cwd, cx);
            }
            let accepted = pane.session_id().is_none() || view.adopt_pane(pane, cx);
            if accepted && let Some(session) = pane.session_id().and_then(|id| self.nav.session(id))
            {
                view.check_prepared(pane, session, window, cx);
            }
            accepted
        });
        accepted.then_some(Content::New(launcher))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn unread_deferred_tab_keeps_the_first_message_composer() {
        let mut session: Session = serde_json::from_value(json!({
            "id":"chat","projectId":"p","title":"Chat","harnessId":"test","createdAt":"",
            "sidebarState":"unread","agentSessionId":"","unreadCount":1,
            "lastSeenAttentionSequence":0,"latestAttentionSequence":0
        }))
        .unwrap();
        assert!(unstarted(&session, false, false));
        assert!(!unstarted(&session, true, false));
        assert!(!unstarted(&session, false, true));
        session.action_required = true;
        assert!(!unstarted(&session, false, false));
        session.action_required = false;
        session.has_unread_error = true;
        assert!(!unstarted(&session, false, false));
        session.has_unread_error = false;
        session.latest_attention_sequence = Some(1);
        assert!(!unstarted(&session, false, false));
        session.latest_attention_sequence = None;
        assert!(!unstarted(&session, false, false));
    }

    #[test]
    fn first_send_stays_in_the_chat_even_when_the_harness_id_arrives_later() {
        let mut session: Session = serde_json::from_value(json!({
            "id":"chat","projectId":"project","title":"New Chat","harnessId":"test","createdAt":""
        }))
        .unwrap();
        assert!(!unstarted(&session, false, false));
        session.agent_session_id = Some(String::new());
        assert!(unstarted(&session, false, false));
        session.latest_attention_sequence = Some(1);
        assert!(!unstarted(&session, false, false));
        session.latest_attention_sequence = Some(0);
        assert!(!unstarted(&session, true, false));
        assert!(!unstarted(&session, false, true));
        session.sidebar_state = "inProgress".into();
        assert!(!unstarted(&session, false, false));
        session.sidebar_state.clear();
        session.agent_session_id = Some("native".into());
        assert!(!unstarted(&session, false, false));
    }
}
