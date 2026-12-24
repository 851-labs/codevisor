use super::{
    Content, Desk, Pane,
    fleet::{PeerAction, PeerTarget},
};
use crate::layout::{Direction, Layout, LocalTab, Subagent};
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
            Some(Content::Subagent(agent, _, view)) if view.entity_id() == key => {
                self.workspace().and_then(|ws| {
                    self.nav.panes_for(&ws.id).find(|pane| {
                        pane.session_id() == Some(agent.parent.as_str())
                            && pane.resource_server_id == agent.server
                    })
                })
            }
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
            .find(|tab| tab.workspace == pane.workspace_id && tab.id == pane.id)?
            .subagent
            .clone()?;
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
                    if let Some(agent) = desk.viewer(&source, view)
                        && let Some(parent) = desk
                            .workspace()
                            .and_then(|ws| {
                                desk.nav.panes_for(&ws.id).find(|p| {
                                    p.session_id() == Some(&agent.parent)
                                        && p.resource_server_id == agent.server
                                })
                            })
                            .cloned()
                    {
                        desk.reveal_pane(&parent, None, w, cx);
                        if let Some(Content::Chat(_, chat)) = desk.views.get(&parent.id) {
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

    fn viewer(&self, id: &str, view: &Entity<TranscriptPane>) -> Option<&Subagent> {
        if !self.visible || self.modal_open() || !self.layout()?.active()?.contains(id) {
            return None;
        }
        match self.views.get(id)? {
            Content::Subagent(agent, _, current) if current == view => Some(agent),
            _ => None,
        }
    }

    fn subagent_document(
        &mut self,
        id: &str,
        view: &Entity<TranscriptPane>,
        target: &OpenDocument,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(agent) = self.viewer(id, view) else {
            return;
        };
        let Some(owner) = self.session_client(agent.server.as_deref()) else {
            return;
        };
        let session = agent.parent.clone();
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
mod tests {
    use super::*;
    use desktop_core::navigation::Navigation;
    use serde_json::json;

    fn parent() -> Pane {
        serde_json::from_value(json!({
            "id":"parent","providerId":"codevisor","paneType":"chat","workspaceId":"w",
            "title":"Parent","resourceKind":"session","resourceId":"s","resourceServerId":"peer","revision":1,"createdAt":""
        })).unwrap()
    }
    fn request(tool: &str, new_tab: bool) -> OpenSubagent {
        OpenSubagent {
            tool_call_id: tool.into(),
            task_id: Some(format!("task-{tool}")),
            title: format!("Agent {tool}"),
            new_tab,
        }
    }
    #[test]
    fn opening_nested_agents_reuses_the_split_but_new_tabs_stay_separate() {
        let mut layout = Layout::default();
        let mut tabs = vec![];
        let parent = parent();
        layout.reconcile([parent.id.as_str()]);
        let first = placement(
            &mut layout,
            &mut tabs,
            &parent,
            &request("one", false),
            true,
        )
        .unwrap();
        assert_eq!(layout.tabs.len(), 1);
        assert_eq!(layout.focus, first);
        assert!(layout.active().unwrap().contains(&parent.id));
        let mut update = request("one", false);
        update.tool_call_id = "followup".into();
        assert_eq!(
            placement(&mut layout, &mut tabs, &parent, &update, false).unwrap(),
            first
        );
        assert_eq!(tabs[0].subagent.as_ref().unwrap().tool_call_id, "one");
        let second = placement(
            &mut layout,
            &mut tabs,
            &parent,
            &request("two", false),
            false,
        )
        .unwrap();
        assert_eq!(first, second);
        assert_eq!(tabs[0].subagent.as_ref().unwrap().tool_call_id, "two");
        let third = placement(
            &mut layout,
            &mut tabs,
            &parent,
            &request("three", true),
            true,
        )
        .unwrap();
        assert_ne!(second, third);
        assert_eq!(layout.tabs.len(), 2);
        assert_eq!(layout.focus, third);
        assert_eq!(
            placement(&mut layout, &mut tabs, &parent, &request("two", true), true).unwrap(),
            second
        );
        assert_eq!(tabs.len(), 2);
        assert_eq!(layout.focus, second);
    }

    #[test]
    fn restored_viewer_is_local_and_cannot_switch_to_a_different_machine_or_survive_its_parent() {
        let mut nav: Navigation = serde_json::from_value(json!({
            "eventCursor":1,"sessions":[],"projects":[],"panes":[],"checkouts":[],
            "workspaces":[{"id":"w","name":"Project","serverId":"host","handle":"one","projectId":"p","isArchived":false,"createdAt":""}]
        })).unwrap();
        nav.panes.push(parent());
        let mut layout = Layout::default();
        layout.reconcile(["parent"]);
        let mut tabs = vec![];
        let id = placement(
            &mut layout,
            &mut tabs,
            &parent(),
            &request("task", false),
            false,
        )
        .unwrap();
        assert_eq!(layout.tabs.len(), 2);
        assert!(layout.active().unwrap().contains(&id));
        let mut restored: Vec<LocalTab> =
            serde_json::from_value(serde_json::to_value(tabs).unwrap()).unwrap();
        LocalTab::project(&mut restored, &mut nav);
        LocalTab::project(&mut restored, &mut nav);
        let viewer = nav.pane(&id).unwrap();
        assert!(LocalTab::is_subagent(viewer));
        assert!(!LocalTab::is_blank(viewer));
        assert!(viewer.session_id().is_none());
        assert_eq!(nav.panes.len(), 2);
        let mut without = nav.clone();
        without.panes.retain(|p| p.id != "parent");
        LocalTab::project(&mut restored.clone(), &mut without);
        assert!(without.panes.is_empty());
        nav.panes[0].resource_server_id = None;
        LocalTab::project(&mut restored, &mut nav);
        assert!(restored.is_empty());
        assert_eq!(nav.panes.len(), 1);
    }
}
