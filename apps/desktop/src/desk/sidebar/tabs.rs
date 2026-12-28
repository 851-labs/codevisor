use super::{Desk, activity::ActivityIndex, groups::repo};
use crate::{
    desk::workspace::is_primary,
    layout::{Layout, Tree},
};
use desktop_core::navigation::{Navigation, Pane, Project, Session, Workspace};
use std::collections::HashMap;

#[derive(Default)]
pub(super) struct ProjectNames<'a> {
    members: HashMap<(&'a str, &'a str), &'a Project>,
    primary: HashMap<&'a str, (&'a str, &'a Project)>,
}

pub(super) struct TabIndex<'a> {
    panes: HashMap<&'a str, &'a Pane>,
    chats: HashMap<&'a str, Vec<&'a Pane>>,
    pub activity: ActivityIndex<'a>,
}

pub(super) struct SidebarTab<'a> {
    pub pane: &'a Pane,
    pub split: bool,
    pub selected: bool,
}

pub(super) struct WorkspaceTabs<'a> {
    archived: bool,
    pub archive_harness: Option<&'a str>,
    pub main: Option<&'a Pane>,
    pub side: Vec<SidebarTab<'a>>,
}

impl<'a> ProjectNames<'a> {
    pub fn new(sources: impl IntoIterator<Item = (&'a str, &'a Navigation)>) -> Self {
        let mut names = Self::default();
        for (server, nav) in sources {
            for project in &nav.projects {
                names.insert(server, project);
            }
        }
        names
    }

    pub fn name(&self, ws: &Workspace) -> Option<&'a str> {
        let key = (ws.server_id.as_str(), ws.project_id.as_str());
        let project = *self.members.get(&key)?;
        let primary = repo(project)
            .and_then(|key| self.primary.get(key))
            .map_or(project, |&(_, primary)| primary);
        Some(&primary.name)
    }

    fn insert(&mut self, server: &'a str, project: &'a Project) {
        self.members.entry((server, &project.id)).or_insert(project);
        let Some(key) = repo(project) else {
            return;
        };
        let primary = self.primary.entry(key).or_insert((server, project));
        let (other, current) = *primary;
        if (&project.created_at, server, &project.id) < (&current.created_at, other, &current.id) {
            *primary = (server, project);
        }
    }
}

pub(in crate::desk) fn visible_side_tab<'a>(
    ws: &Workspace,
    tab: &Tree,
    panes: &HashMap<&str, &Pane>,
    session: impl Fn(&str) -> Option<&'a Session>,
) -> bool {
    tab.any_pane(&|id| {
        panes
            .get(id)
            .is_none_or(|pane| !agent_chat(ws, pane, &session))
    })
}

fn agent_chat<'a>(
    ws: &Workspace,
    pane: &Pane,
    session: &impl Fn(&str) -> Option<&'a Session>,
) -> bool {
    if pane.workspace_id != ws.id
        || pane
            .resource_server_id
            .as_deref()
            .is_some_and(|id| id != ws.server_id)
    {
        return false;
    }
    let Some(chat) = pane.session_id().and_then(session) else {
        return false;
    };
    chat.created_by_agent_id.is_some()
        && !chat.is_detached
        && chat
            .server_id
            .as_deref()
            .is_none_or(|id| id == ws.server_id)
        && chat
            .workspace_id
            .as_deref()
            .is_none_or(|id| id.eq_ignore_ascii_case(&ws.id))
}

impl Desk {
    pub(super) fn tab_guest<'a>(
        &self,
        pane: &Pane,
        indices: &HashMap<&str, (&'a Desk, TabIndex<'_>)>,
    ) -> Option<&'a Desk> {
        let pane = self.bot_pages.pane(&pane.id).unwrap_or(pane);
        let server = pane
            .resource_server_id
            .as_deref()
            .filter(|id| *id != self.machine.id)?;
        let (owner, _) = indices.get(server)?;
        let client = self
            .routes
            .resource_client(&self.machine.id, &self.client, Some(server))?;
        (client.connection_id() == owner.client.connection_id()).then_some(*owner)
    }
}

impl WorkspaceTabs<'_> {
    pub fn apply_visibility(&mut self, closed: bool, focused: bool) {
        if self.archived {
            self.side.clear();
        } else if closed {
            self.side.retain(|tab| focused && tab.selected);
        }
    }

    pub fn main_selected(&self, focused: bool) -> bool {
        focused && !self.side.iter().any(|tab| tab.selected)
    }
}

impl<'a> TabIndex<'a> {
    pub fn new(nav: &'a Navigation) -> Self {
        let mut panes = HashMap::with_capacity(nav.panes.len());
        let mut chats = HashMap::<_, Vec<_>>::new();
        for pane in &nav.panes {
            panes.insert(pane.id.as_str(), pane);
            if pane.session_id().is_some() {
                chats
                    .entry(pane.workspace_id.as_str())
                    .or_default()
                    .push(pane);
            }
        }
        Self {
            panes,
            chats,
            activity: ActivityIndex::new(nav),
        }
    }

    pub fn session(&self, server: &str, id: &str) -> Option<&'a Session> {
        self.activity.session(server, id)
    }

    pub fn main_chat(&self, ws: &Workspace) -> Option<&'a Pane> {
        ws.main_session_id.as_ref()?;
        self.chats
            .get(ws.id.as_str())?
            .iter()
            .copied()
            .rfind(|pane| is_primary(ws, pane))
    }

    fn archive_harness(&self, ws: &Workspace) -> Option<&'a str> {
        if !ws.is_archived {
            return None;
        }
        let id = ws.main_session_id.as_deref()?;
        let session = self.session(&ws.server_id, id)?;
        (session.is_archived
            && session.project_id == ws.project_id
            && session.workspace_id.as_deref() == Some(&ws.id)
            && !session.harness_id.is_empty())
        .then_some(&session.harness_id)
    }

    pub fn tabs(&self, ws: &Workspace, layout: Option<&Layout>) -> WorkspaceTabs<'a> {
        let mut result = WorkspaceTabs {
            archived: ws.is_archived,
            archive_harness: self.archive_harness(ws),
            main: None,
            side: Vec::new(),
        };
        let Some(layout) = layout else {
            return result;
        };
        let main = self.main_chat(ws);
        for (index, tab) in layout
            .main_first(main.map(|pane| pane.id.as_str()))
            .enumerate()
        {
            if index == 0 {
                result.main = self
                    .panes
                    .get(layout.tab_focus(tab))
                    .copied()
                    .filter(|p| p.workspace_id == ws.id);
                continue;
            }
            let selected = tab.contains(&layout.focus);
            if !selected
                && !visible_side_tab(ws, tab, &self.panes, |id| self.session(&ws.server_id, id))
            {
                continue;
            }
            if let Some(&pane) = self.panes.get(layout.tab_focus(tab))
                && pane.workspace_id == ws.id
            {
                result.side.push(SidebarTab {
                    pane,
                    selected,
                    split: matches!(tab, Tree::Split { .. }),
                });
            }
        }
        result
    }
}

pub(super) fn step(count: usize, from: Option<usize>, forward: bool) -> Option<usize> {
    if count == 0 {
        return None;
    }
    let index = match (from, forward) {
        (Some(index), true) => (index + 1) % count,
        (Some(index), false) => (index + count - 1) % count,
        (None, true) => 0,
        (None, false) => count - 1,
    };
    (Some(index) != from).then_some(index)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::Direction;
    use serde_json::json;

    fn fixture() -> (Navigation, Layout) {
        let mut nav = Navigation::default();
        nav.workspaces.push(
            serde_json::from_value(json!({
                "id":"ws","serverId":"server","projectId":"p","name":"Renamed","handle":"test",
                "mainSessionId":"main","isArchived":false,"createdAt":""
            }))
            .unwrap(),
        );
        for id in ["main", "side", "agent", "term", "file"] {
            let chat = !matches!(id, "term" | "file");
            if chat {
                nav.sessions.push(
                    serde_json::from_value(json!({
                        "id":id,"projectId":"p","title":format!("Session {id}"),
                        "harnessId":"h","createdAt":"",
                        "createdByAgentId":(id=="agent").then_some("owner")
                    }))
                    .unwrap(),
                );
            }
            nav.panes.push(
                serde_json::from_value(json!({
                    "id":id, "workspaceId":"ws", "providerId":"codevisor",
                    "paneType":if chat {"chat"} else {id}, "title":"Old",
                    "resourceKind":chat.then_some("session"),"resourceId":id,"revision":1,
                    "liveTitle":format!("Live {id}"),"createdAt":""
                }))
                .unwrap(),
            );
        }
        let mut layout = Layout::default();
        layout.reconcile(nav.panes.iter().map(|p| p.id.as_str()));
        (nav, layout)
    }

    #[test]
    fn a_remote_tab_cannot_use_the_hosts_agent_or_status_with_the_same_id() {
        let (mut nav, layout) = fixture();
        nav.panes
            .iter_mut()
            .find(|p| p.id == "agent")
            .unwrap()
            .resource_server_id = Some("guest".into());
        nav.sessions
            .iter_mut()
            .find(|s| s.id == "agent")
            .unwrap()
            .server_id = Some("server".into());
        let index = TabIndex::new(&nav);
        assert!(index.session("guest", "agent").is_none());
        assert!(index.session("server", "AGENT").is_some());
        assert!(
            index
                .tabs(&nav.workspaces[0], Some(&layout))
                .side
                .iter()
                .any(|t| t.pane.id == "agent")
        );
    }

    #[test]
    fn a_guest_chat_with_the_main_session_id_stays_in_the_sidebar_as_a_side_tab() {
        let (mut nav, mut layout) = fixture();
        let guest = nav.panes.iter_mut().find(|p| p.id == "side").unwrap();
        guest.resource_server_id = Some("guest".into());
        guest.resource_id = Some("main".into());
        layout.reconcile(["side", "main"]);

        let tabs = TabIndex::new(&nav).tabs(&nav.workspaces[0], Some(&layout));
        assert_eq!(tabs.main.unwrap().id, "main");
        assert_eq!(tabs.side[0].pane.id, "side");
    }

    #[test]
    fn titles_follow_renames_of_the_workspace_or_chat_and_live_terminal_changes() {
        let (nav, _) = fixture();
        assert_eq!(nav.pane_title(nav.pane("main").unwrap()), "Renamed");
        assert_eq!(nav.pane_title(nav.pane("side").unwrap()), "Session side");
        assert_eq!(nav.pane_title(nav.pane("term").unwrap()), "Live term");
    }

    #[test]
    fn a_split_with_the_main_chat_never_adds_a_row_and_side_splits_show_last_focus() {
        let (nav, mut layout) = fixture();
        layout.group("file", "side", Direction::Left);
        layout.select("side");
        layout.group("term", "main", Direction::Up);
        let index = TabIndex::new(&nav);
        let tabs = index.tabs(&nav.workspaces[0], Some(&layout));
        assert_eq!(
            tabs.main.unwrap().id,
            layout.tab_focus(layout.tabs.iter().find(|tab| tab.contains("main")).unwrap())
        );
        assert_eq!(tabs.side.len(), 1);
        let tab = &tabs.side[0];
        assert!(tab.split && !tab.selected);
        assert_eq!(tab.pane.id, "side");
        layout.select("file");
        let tabs = index.tabs(&nav.workspaces[0], Some(&layout));
        assert!(tabs.side[0].selected);
        assert_eq!(tabs.side[0].pane.id, "file");
    }

    #[test]
    fn only_the_open_agent_tab_is_listed_until_detached() {
        let (mut nav, mut layout) = fixture();
        layout.reconcile(["agent", "main"]);
        let index = TabIndex::new(&nav);
        let workspace = &nav.workspaces[0];
        layout.select("main");
        assert!(index.tabs(workspace, Some(&layout)).side.is_empty());
        layout.select("agent");
        assert!(index.tabs(workspace, Some(&layout)).side[0].selected);
        layout.select("main");
        nav.sessions
            .iter_mut()
            .find(|s| s.id == "agent")
            .unwrap()
            .is_detached = true;
        let tabs = TabIndex::new(&nav).tabs(workspace, Some(&layout));
        assert_eq!(tabs.side[0].pane.id, "agent");
        assert!(!tabs.side[0].selected);
    }

    #[test]
    fn first_tab_represents_a_workspace_with_no_main_chat() {
        let (mut nav, mut layout) = fixture();
        layout.reconcile(["term", "file"]);
        nav.workspaces[0].main_session_id = None;
        let tabs = TabIndex::new(&nav).tabs(&nav.workspaces[0], Some(&layout));
        assert_eq!(tabs.main.unwrap().id, "term");
        assert_eq!(tabs.side.len(), 1);
        assert_eq!(tabs.side[0].pane.id, "file");
    }

    #[test]
    fn active_tabs_preserve_the_active_split_and_collapse_with_their_group() {
        let (nav, mut layout) = fixture();
        layout.group("file", "side", Direction::Left);
        layout.select("side");
        let index = TabIndex::new(&nav);
        let workspace = &nav.workspaces[0];
        let mut tabs = index.tabs(workspace, Some(&layout));
        tabs.apply_visibility(false, false);
        assert!(tabs.side.iter().any(|tab| tab.pane.id == "term"));
        assert!(!tabs.main_selected(true));
        tabs.apply_visibility(true, true);
        assert_eq!(tabs.side.len(), 1);
        assert!(tabs.side[0].split);
        assert_eq!(tabs.side[0].pane.id, "side");
        tabs.apply_visibility(true, false);
        assert!(tabs.side.is_empty());
    }

    #[test]
    fn archive_icon_uses_only_the_matching_archived_main_chat() {
        let (mut nav, _) = fixture();
        nav.workspaces[0].is_archived = true;
        let harness = |nav: &Navigation| {
            TabIndex::new(nav)
                .archive_harness(&nav.workspaces[0])
                .map(str::to_owned)
        };
        let main = &mut nav.sessions[0];
        main.workspace_id = Some("ws".into());
        main.server_id = Some("server".into());
        assert_eq!(harness(&nav), None);
        nav.sessions[0].is_archived = true;
        assert_eq!(harness(&nav).as_deref(), Some("h"));
        nav.sessions[0].server_id = Some("guest".into());
        assert_eq!(harness(&nav), None);
        nav.sessions[0].server_id = Some("server".into());
        nav.sessions[0].workspace_id = Some("other".into());
        assert_eq!(harness(&nav), None);
        nav.sessions[0].workspace_id = Some("ws".into());
        nav.sessions.push(nav.sessions[0].clone());
        assert_eq!(harness(&nav), None);
    }

    #[test]
    fn archived_workspace_is_a_single_sidebar_stop_for_every_selected_tab() {
        let (mut nav, mut layout) = fixture();
        nav.workspaces[0].is_archived = true;
        layout.select("term");
        let index = TabIndex::new(&nav);
        for closed in [true, false] {
            for focused in [true, false] {
                let mut tabs = index.tabs(&nav.workspaces[0], Some(&layout));
                assert!(
                    tabs.side
                        .iter()
                        .any(|tab| tab.selected && tab.pane.id == "term")
                );
                tabs.apply_visibility(closed, focused);
                assert!(tabs.side.is_empty());
                assert_eq!(tabs.main.unwrap().id, "main");
                assert_eq!(tabs.main_selected(focused), focused);
            }
        }
        assert_eq!(layout.focus, "term");
    }

    #[test]
    fn stepping_wraps_across_new_chat_and_skips_an_empty_list() {
        assert_eq!(step(0, None, false), None);
        assert_eq!(step(1, Some(0), true), None);
        assert_eq!(step(4, None, true), Some(0));
        assert_eq!(step(4, None, false), Some(3));
        assert_eq!(step(4, Some(0), false), Some(3));
        assert_eq!(step(4, Some(3), true), Some(0));
        assert_eq!(step(4, Some(1), true), Some(2));
    }
}
