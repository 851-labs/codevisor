use super::{
    Content, Desk, Pane,
    fleet::{PeerAction, PeerTarget},
};
use crate::layout::{Direction, Layout, LocalTab, Subagent};
use desktop_core::{
    Client, ConnectionId,
    navigation::{Navigation, Session},
};
use desktop_transcript::{
    OpenDocument, OpenMarkdownLink, OpenSubagent, TranscriptEvent, TranscriptPane,
};
use gpui::{AppContext, Context, Entity, EntityId, EventEmitter, Window};

fn placement(
    layout: &mut Layout,
    tabs: &mut Vec<LocalTab>,
    parent: &Pane,
    request: &OpenSubagent,
    room_to_split: bool,
) -> Result<String, &'static str> {
    let agent = Subagent {
        parent: parent
            .session_id()
            .ok_or("Chat is unavailable.")?
            .to_owned(),
        server: parent.resource_server_id.clone(),
        tool_call_id: request.tool_call_id.clone(),
        task_id: request.task_id.clone(),
        title: request.title.clone(),
    };
    let workspace = &parent.workspace_id;
    let sibling = layout
        .tabs
        .iter()
        .find(|tree| tree.contains(&parent.id))
        .ok_or("Chat tab is unavailable.")?;
    if let Some(tab) = tabs.iter().find(|tab| {
        tab.workspace == *workspace && tab.subagent.as_ref().is_some_and(|a| a.same_task(&agent))
    }) {
        let id = tab.id.clone();
        layout.select(&id);
        return Ok(id);
    }
    let split = !request.new_tab && !layout.is_floating(&parent.id);
    if split
        && let Some(tab) = tabs.iter_mut().find(|tab| {
            tab.workspace == *workspace
                && sibling.contains(&tab.id)
                && tab.subagent.as_ref().is_some_and(|a| a.same_parent(&agent))
        })
    {
        tab.subagent = Some(agent);
        layout.select(&tab.id);
        return Ok(tab.id.clone());
    }
    let mut tab = LocalTab::new(workspace);
    tab.subagent = Some(agent);
    layout.add_local(
        &tab,
        (split && room_to_split).then_some((&parent.id, Direction::Right)),
        true,
    )?;
    let id = tab.id.clone();
    tabs.push(tab);
    Ok(id)
}

fn viewer_parent<'a>(
    nav: &'a Navigation,
    tabs: &[LocalTab],
    workspace: &str,
    id: &str,
    agent: &Subagent,
) -> Option<&'a Pane> {
    let viewer = nav.pane(id)?;
    if viewer.workspace_id != workspace
        || tabs.iter().find_map(|tab| tab.subagent_for(viewer)) != Some(agent)
    {
        return None;
    }
    let mut candidates = nav.panes_for(&viewer.workspace_id).filter(|p| {
        p.session_id() == Some(agent.parent.as_str()) && p.resource_server_id == agent.server
    });
    let parent = candidates.next()?;
    candidates.next().is_none().then_some(parent)
}

fn valid_owner(
    parent: &Pane,
    host: &str,
    session: &Session,
    expected: ConnectionId,
    current: ConnectionId,
) -> bool {
    let server = parent.resource_server_id.as_deref().unwrap_or(host);
    expected == current
        && !session.is_archived
        && parent.session_id() == Some(session.id.as_str())
        && session
            .server_id
            .as_deref()
            .is_none_or(|owner| owner == server)
        && (server != host
            || session
                .workspace_id
                .as_ref()
                .is_none_or(|id| *id == parent.workspace_id))
}

impl Desk {
    pub(super) fn watch_transcript<
        T: EventEmitter<OpenSubagent>
            + EventEmitter<OpenMarkdownLink>
            + EventEmitter<desktop_transcript::OpenHarnessAccounts>
            + 'static,
    >(
        view: &Entity<T>,
        id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let source = id.to_owned();
        cx.subscribe_in(
            view,
            window,
            move |desk, view, event: &desktop_transcript::OpenHarnessAccounts, window, cx| {
                if !desk.visible
                    || desk.modal_open()
                    || desk.archived()
                    || !desk
                        .layout()
                        .and_then(Layout::active)
                        .is_some_and(|tree| tree.contains(&source))
                {
                    return;
                }
                let Some(Content::Chat(_, chat)) = desk.views.get(&source) else {
                    return;
                };
                if chat.entity_id() != view.entity_id()
                    || chat.read(cx).connection_id() != event.connection_id
                    || chat.read(cx).session_id() != event.session_id
                {
                    return;
                }
                desk.manage_harnesses(
                    Some(event.connection_id),
                    event.harness_id.as_deref(),
                    window,
                    cx,
                );
            },
        )
        .detach();
        let source = id.to_owned();
        cx.subscribe_in(
            view,
            window,
            move |desk, view, event: &OpenMarkdownLink, window, cx| {
                if !desk.visible
                    || desk.modal_open()
                    || desk.archived()
                    || !desk
                        .layout()
                        .and_then(Layout::active)
                        .is_some_and(|tree| tree.contains(&source))
                {
                    return;
                }
                let current = match desk.views.get(&source) {
                    Some(Content::Chat(_, chat)) => chat.entity_id(),
                    Some(Content::Subagent(_, _, transcript)) => transcript.entity_id(),
                    _ => return,
                };
                if current == view.entity_id() {
                    desk.open_browser_link(&source, &event.url, event.destination, window, cx);
                }
            },
        )
        .detach();
        let source = id.to_owned();
        cx.subscribe_in(
            view,
            window,
            move |desk, view, event: &OpenSubagent, window, cx| {
                desk.open_subagent(&source, view.entity_id(), event, window, cx);
            },
        )
        .detach();
    }

    fn open_subagent(
        &mut self,
        source: &str,
        key: EntityId,
        request: &OpenSubagent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.visible
            || self.archived()
            || self.modal_open()
            || self.bots.is_some()
            || !self
                .layout()
                .and_then(Layout::active)
                .is_some_and(|tree| tree.contains(source))
            || request.tool_call_id.trim().is_empty()
        {
            return;
        }
        let parent = match self.views.get(source) {
            Some(Content::Chat(_, view)) if view.entity_id() == key => self.nav.pane(source),
            Some(Content::Subagent(..)) => self.viewer(source, key, cx).map(|(parent, _)| parent),
            _ => None,
        };
        let Some(parent) = parent.cloned() else {
            return;
        };
        let room_to_split = self
            .pane_size(&parent.id)
            .is_some_and(|area| Direction::Right.can_split(area));
        let Some(layout) = self.state.layouts.get_mut(&parent.workspace_id) else {
            return;
        };
        match placement(
            layout,
            &mut self.state.local_tabs,
            &parent,
            request,
            room_to_split,
        ) {
            Ok(id) => {
                if let Some(Content::Subagent(previous, _, _)) = self.views.get(&id)
                    && self
                        .state
                        .local_tabs
                        .iter()
                        .find(|tab| tab.id == id)
                        .and_then(|tab| tab.subagent.as_ref())
                        != Some(previous)
                {
                    self.views.remove(&id);
                }
                self.pending_session = None;
                self.pending = None;
                self.reconcile(window, cx);
                self.show(true, window, cx);
                self.save(cx);
            }
            Err(message) => self.notice = Some(message.into()),
        }
        cx.notify();
    }

    pub(super) fn subagent_view(
        &self,
        pane: &Pane,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Content> {
        let agent = self
            .state
            .local_tabs
            .iter()
            .find_map(|tab| tab.subagent_for(pane))?
            .clone();
        let client = self.session_client(agent.server.as_deref())?;
        let connection = client.connection_id();
        let request = OpenSubagent {
            tool_call_id: agent.tool_call_id.clone(),
            task_id: agent.task_id.clone(),
            title: agent.title.clone(),
            new_tab: false,
        };
        let view = cx.new(|cx| {
            TranscriptPane::new_subagent(client, agent.parent.clone(), request, window, cx)
        });
        Self::watch_transcript(&view, &pane.id, window, cx);
        let source = pane.id.clone();
        cx.subscribe_in(
            &view,
            window,
            move |desk, view, target: &OpenDocument, w, cx| {
                desk.subagent_document(&source, view, target, w, cx);
            },
        )
        .detach();
        let source = pane.id.clone();
        cx.subscribe_in(
            &view,
            window,
            move |desk, view, event: &TranscriptEvent, w, cx| match event {
                TranscriptEvent::OpenFile(path) => desk.subagent_document(
                    &source,
                    view,
                    &OpenDocument {
                        path: path.clone(),
                        line: None,
                    },
                    w,
                    cx,
                ),
                TranscriptEvent::Quote(text) => {
                    if let Some((parent, owner)) = desk.viewer(&source, view.entity_id(), cx) {
                        let parent = parent.clone();
                        desk.reveal_pane(&parent, None, w, cx);
                        if let Some(Content::Chat(session, chat)) = desk.views.get(&parent.id)
                            && parent.session_id() == Some(session.as_str())
                            && chat.read(cx).connection_id() == owner.connection_id()
                        {
                            chat.update(cx, |chat, cx| chat.insert(text.clone(), w, cx));
                        }
                    }
                }
                TranscriptEvent::RefreshSession => {}
            },
        )
        .detach();
        Some(Content::Subagent(agent, connection, view))
    }

    fn viewer(&self, id: &str, key: EntityId, cx: &gpui::App) -> Option<(&Pane, Client)> {
        if !self.visible
            || self.modal_open()
            || self.offline.is_some()
            || self.bots.is_some()
            || !self.layout()?.active()?.contains(id)
        {
            return None;
        }
        let Content::Subagent(agent, connection, view) = self.views.get(id)? else {
            return None;
        };
        if view.entity_id() != key {
            return None;
        }
        let workspace = self.workspace().filter(|ws| !ws.is_archived)?;
        let parent = viewer_parent(&self.nav, &self.state.local_tabs, &workspace.id, id, agent)?;
        let (owner, session) = self.chat_owner(parent, cx)?;
        valid_owner(
            parent,
            &self.machine.id,
            &session,
            *connection,
            owner.connection_id(),
        )
        .then_some((parent, owner))
    }

    fn subagent_document(
        &mut self,
        id: &str,
        view: &Entity<TranscriptPane>,
        target: &OpenDocument,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some((parent, owner)) = self.viewer(id, view.entity_id(), cx) else {
            return;
        };
        let Some(session) = parent.session_id().map(str::to_owned) else {
            return;
        };
        if owner.connection_id() == self.client.connection_id() {
            self.open_chat_document(&session, target, w, cx);
        } else {
            self.send_to_peer(
                PeerTarget {
                    connection: owner.connection_id(),
                    action: PeerAction::Document {
                        session,
                        target: target.clone(),
                    },
                },
                cx,
            );
        }
    }
}

#[cfg(test)]
mod tests;
