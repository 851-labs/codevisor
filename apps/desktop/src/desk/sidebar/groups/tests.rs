use super::*;
use crate::profile::Grouping;
use serde_json::json;

const SECTION: Uuid = Uuid::from_u128(82);

pub(in crate::desk::sidebar) fn connection() -> desktop_core::ConnectionId {
    desktop_core::Client::new("http://127.0.0.1:3000", None)
        .unwrap()
        .connection_id()
}

pub(in crate::desk::sidebar) fn pending(server: &str, id: u128) -> PendingRow {
    PendingRow {
        id: Uuid::from_u128(id),
        owner: connection(),
        server: server.into(),
        workspace: None,
        project: Some("p".into()),
        project_name: Some("Project".into()),
        title: format!("Draft {id}"),
        status: "Starting chat…",
        busy: true,
        selected: false,
    }
}

fn fixture(n: usize) -> (Navigation, ServerState, Sections, Machine) {
    let machine = serde_json::from_value(
        json!({"id":"host","name":"Server name","platform":"linux","version":"1"}),
    )
    .unwrap();
    let mut nav = Navigation::default();
    for p in ["p", "q", "bot"] {
        nav.projects.push(
            serde_json::from_value(json!({"id":p,"name":p,"isBot":p=="bot","locations":[]}))
                .unwrap(),
        );
    }
    for i in 0..n {
        nav.workspaces.push(serde_json::from_value(json!({
            "id":i.to_string(),"name":format!("Workspace {i}"),"projectId":if i%2==0{"p"}else{"q"},
            "handle":format!("handle-{i}"),"serverId":"host","isArchived":false,"createdAt":"",
            "sidebarPosition":format!("111111111111{i:03x}1"),"sidebarOrderRevision":i+9,"mainSessionId":format!("s{i}")
        })).unwrap());
        nav.sessions.push(serde_json::from_value(json!({
            "id":format!("s{i}"),"title":"Chat","workspaceId":i.to_string(),"projectId":"p","createdAt":"","harnessId":"test"
        })).unwrap());
    }
    let stamp = json!({"wallMs":1,"counter":0});
    let sections=serde_json::from_value(json!({"entries":[
        {"key":format!("section:{SECTION}"),"timestamp":stamp,"value":{"name":"Active","position":"1111111111111"}},
        {"key":"member:1","timestamp":stamp,"value":{"section":SECTION}},
        {"key":"member:2","timestamp":stamp,"value":{"section":SECTION}},
    ]})).unwrap();
    (nav, ServerState::default(), sections, machine)
}

impl<'a> Listing<'a> {
    fn active_sections(&self) -> Vec<Vec<&'a str>> {
        self.sections()
            .into_iter()
            .map(|group| group.into_iter().map(|w| w.id.as_str()).collect())
            .collect()
    }
}

fn ids(group: &Group<'_>) -> Vec<String> {
    group.roots.iter().map(|w| w.id.clone()).collect()
}

#[test]
fn pinning_takes_priority_over_sections_bots_are_excluded_and_empty_sections_keep_their_header() {
    let (mut nav, mut state, sections, machine) = fixture(5);
    state.pinned.insert("1".into());
    nav.workspaces[2].project_id = "bot".into();
    nav.workspaces[3].is_archived = true;
    let list = Listing::new(&nav, &state, &sections, &machine, PAGE);
    assert_eq!(
        list.groups.iter().map(|g| g.id.clone()).collect::<Vec<_>>(),
        [Id::Pinned, Id::Custom(SECTION), Id::List, Id::Archive]
    );
    assert_eq!(ids(&list.groups[0]), ["1"]);
    assert!(list.groups[1].roots.is_empty());
    assert_eq!(ids(&list.groups[2]), ["0", "4"]);
    assert_eq!(ids(&list.groups[3]), ["3"]);
    assert!(list.groups[3].closed);
    state.pinned.clear();
    assert_eq!(
        ids(&Listing::new(&nav, &state, &sections, &machine, PAGE).groups[0]),
        ["1"]
    );
}

#[test]
fn palette_searches_every_active_group_once_in_expanded_sidebar_order() {
    let (mut nav, mut state, sections, machine) = fixture(9);
    state.grouping = Grouping::Project;
    state.group_order = vec!["project:q".into()];
    state.collapsed.extend([
        "Workspaces".into(),
        "project:q".into(),
        format!("section:{SECTION}"),
    ]);
    state.pinned.insert("4".into());
    nav.workspaces[5].is_archived = true;
    nav.workspaces[6].project_id = "bot".into();
    nav.workspaces[7].id = "Ada".into();
    nav.workspaces[8].id = "ADA".into();
    let list = Listing::build(&nav, &state, &sections, &machine, None, Vec::new());
    assert_eq!(
        list.destinations()
            .iter()
            .map(|w| w.id.as_str())
            .collect::<Vec<_>>(),
        ["4", "1", "2", "3", "Ada", "0"]
    );
}

#[test]
fn grouping_preserves_order_and_independent_collapsed_keys() {
    let (nav, mut state, sections, machine) = fixture(6);
    state.grouping = Grouping::Project;
    state.group_order = vec!["project:q".into()];
    state.collapsed.insert("project:p".into());
    let list = Listing::new(&nav, &state, &sections, &machine, PAGE);
    assert_eq!(list.groups[1].title, "Projects");
    assert_eq!(ids(&list.groups[2]), ["3", "5"]);
    assert!(list.groups[3].closed);
    state.grouping = Grouping::Machine;
    let list = Listing::new(&nav, &state, &sections, &machine, PAGE);
    assert_eq!(list.groups[2].title, "Server name");
    assert!(!list.groups[2].closed);
    state.collapsed.insert("Workspaces".into());
    assert_eq!(
        Listing::new(&nav, &state, &sections, &machine, PAGE)
            .groups
            .len(),
        2
    );
}

#[test]
fn archived_page_includes_the_selected_workspace_even_if_it_is_older() {
    let (mut nav, mut state, sections, machine) = fixture(15);
    for w in &mut nav.workspaces {
        w.is_archived = true;
    }
    nav.workspaces[11].archived_at = Some("2026-01-01".into());
    let list = Listing::new(&nav, &state, &sections, &machine, PAGE);
    let archive = list.groups.last().unwrap();
    assert!(archive.more);
    assert_eq!(archive.roots.len(), PAGE);
    assert_eq!(archive.roots[0].id, "11");
    state.selected = Some("14".into());
    let list = Listing::new(&nav, &state, &sections, &machine, PAGE);
    let archive = list.groups.last().unwrap();
    assert!(!archive.more);
    assert_eq!(archive.roots.last().unwrap().id, "14");
    let mut shown = list.visible_rows(archive);
    assert!(matches!(shown.next().unwrap().entry, Entry::Workspace(ws) if ws.id == "14"));
    assert!(shown.next().is_none());
}

#[test]
fn archive_neighbors_follow_visible_sections_and_include_nested_forks_but_skip_quiet_children() {
    let (mut nav, mut state, sections, machine) = fixture(10);
    state.pinned.insert("1".into());
    state.grouping = Grouping::Project;
    state.group_order = vec!["project:q".into()];
    state.collapsed.remove("Archived");
    nav.sessions[3].created_by_agent_id = Some("s0".into());
    nav.sessions[3].created_by_agent_machine_id = Some("host".into());
    nav.sessions[5].forked_from_agent_id = Some("s1".into());
    nav.sessions[5].forked_from_agent_machine_id = Some("host".into());
    nav.workspaces[7].is_archived = true;
    nav.workspaces[8].project_id = "bot".into();

    let list = Listing::new(&nav, &state, &sections, &machine, PAGE);
    assert_eq!(
        list.active_sections(),
        [vec!["1", "5"], vec!["2"], vec!["9"], vec!["0", "4", "6"]]
    );
}

#[test]
fn a_collapsed_list_keeps_the_selected_child_in_its_place_without_exposing_other_rows() {
    let (mut nav, mut state, sections, machine) = fixture(6);
    state.grouping = Grouping::Machine;
    state.pinned.insert("4".into());
    state.selected = Some("3".into());
    state.collapsed.insert(Id::List.key());
    nav.sessions[3].created_by_agent_id = Some("s0".into());
    nav.sessions[3].created_by_agent_machine_id = Some("host".into());

    let list = Listing::new(&nav, &state, &sections, &machine, PAGE);
    assert_eq!(
        list.active_sections(),
        [vec!["4"], vec!["1", "2"], vec!["3"]]
    );
    let mut rows = list.visible_rows(list.groups.last().unwrap());
    assert_eq!(rows.next().unwrap().depth, 0);
}

fn forks_of_quiet_child(count: usize) -> (Navigation, ServerState, Sections, Machine) {
    let (mut nav, state, sections, machine) = fixture(2 + count);
    nav.sessions[1].created_by_agent_id = Some("s0".into());
    nav.sessions[1].created_by_agent_machine_id = Some("host".into());
    for session in &mut nav.sessions[2..] {
        session.forked_from_agent_id = Some("s1".into());
        session.forked_from_agent_machine_id = Some("host".into());
    }
    (nav, state, sections, machine)
}

#[test]
fn a_pinned_user_fork_ignores_a_stale_pin_on_its_quiet_parent() {
    let (nav, mut state, sections, machine) = forks_of_quiet_child(1);
    state.pinned = ["1".into(), "2".into()].into();

    for (selected, main) in [(None, vec!["0"]), (Some("1"), vec!["0", "1"])] {
        state.selected = selected.map(str::to_owned);
        let list = Listing::new(&nav, &state, &sections, &machine, PAGE);

        assert_eq!(list.groups[0].id, Id::Pinned);
        assert_eq!(ids(&list.groups[0]), ["2"]);
        assert_eq!(list.active_sections(), [vec!["2"], main]);
        assert!(!list.tree.can_pin("host", "1"));
    }
}

#[test]
fn a_detached_pinned_parent_keeps_its_pinned_fork_nested_until_archived() {
    let (mut nav, mut state, sections, machine) = forks_of_quiet_child(1);
    state.pinned = ["1".into(), "2".into()].into();
    nav.sessions[1].is_detached = true;

    let list = Listing::new(&nav, &state, &sections, &machine, PAGE);
    assert_eq!(list.groups[0].id, Id::Pinned);
    assert_eq!(ids(&list.groups[0]), ["1"]);
    assert_eq!(list.active_sections(), [vec!["1", "2"], vec!["0"]]);

    nav.workspaces[1].is_archived = true;
    let list = Listing::new(&nav, &state, &sections, &machine, PAGE);
    assert_eq!(list.groups[0].id, Id::Pinned);
    assert_eq!(ids(&list.groups[0]), ["2"]);
    let archive = list.groups.last().unwrap();
    assert_eq!(archive.id, Id::Archive);
    assert_eq!(ids(archive), ["1"]);
}

#[test]
fn quiet_children_hide_forks_attach_to_shown_ancestor_and_detaching_removes_the_link() {
    let (mut nav, mut state, _, _) = forks_of_quiet_child(3);
    nav.sessions[3].is_detached = true;
    nav.sessions[4].forked_from_agent_machine_id = Some("wrong".into());
    let rows = |state: &ServerState| {
        let tree = Tree::new(&nav, state);
        tree.rows(&tree.roots)
            .into_iter()
            .map(|(w, d)| (w.id.as_str(), d))
            .collect::<Vec<_>>()
    };
    assert_eq!(rows(&state), [("0", 0), ("2", 1), ("3", 0), ("4", 0)]);
    state.selected = Some("1".into());
    assert_eq!(
        rows(&state),
        [("0", 0), ("1", 1), ("2", 2), ("3", 0), ("4", 0)]
    );
    state.pinned.insert("2".into());
    assert_eq!(rows(&state)[2], ("2", 0));
    assert!(!Tree::new(&nav, &state).can_pin("host", "1"));
}

#[test]
fn only_roots_on_the_owning_machine_can_be_assigned_to_sections() {
    let (mut nav, mut state, _, _) = fixture(4);
    nav.sessions[1].forked_from_agent_id = Some("s0".into());
    nav.sessions[1].forked_from_agent_machine_id = Some("host".into());
    nav.sessions[2].created_by_agent_id = Some("s0".into());
    nav.sessions[2].created_by_agent_machine_id = Some("host".into());
    nav.workspaces[3].is_archived = true;
    let tree = Tree::new(&nav, &state);
    assert!(tree.is_root("host", "0"));
    assert!(!tree.is_root("other", "0"));
    assert!(tree.can_pin("host", "1"));
    assert!(!tree.is_root("host", "1"));
    assert!(!tree.is_root("host", "2"));
    assert!(!tree.is_root("host", "3"));
    state.pinned.insert("1".into());
    assert!(Tree::new(&nav, &state).is_root("host", "1"));
    state.pinned.insert("0".into());
    assert!(!Tree::new(&nav, &state).is_root("host", "1"));
}

#[test]
fn invalid_parent_cycle_does_not_lose_rows_or_orphan_valid_descendants() {
    let (mut nav, state, _, _) = fixture(3);
    for (i, other) in [1, 0, 0].into_iter().enumerate() {
        nav.sessions[i].forked_from_agent_id = Some(format!("s{other}"));
        nav.sessions[i].forked_from_agent_machine_id = Some("host".into());
    }
    let tree = Tree::new(&nav, &state);
    assert_eq!(tree.roots.len(), 2);
    assert_eq!(
        tree.rows(&tree.roots)
            .iter()
            .map(|(ws, d)| (ws.id.as_str(), *d))
            .collect::<Vec<_>>(),
        [("0", 0), ("2", 1), ("1", 0)]
    );
}

#[test]
fn cross_section_drag_uses_the_right_revision_and_only_the_destination_neighbours() {
    let (nav, state, sections, machine) = fixture(5);
    let list = Listing::new(&nav, &state, &sections, &machine, PAGE);
    let target = &list.groups[0];
    let moving = &nav.workspaces[4];
    let change = order(moving, target, ("host", "1"), true).unwrap().unwrap();
    assert_eq!(change.body()["sidebarOrder"]["expectedRevision"], 13);
    assert!(target.roots[0].sidebar_position.as_ref().unwrap() < &change.position);
    assert!(target.roots[1].sidebar_position.as_ref().unwrap() > &change.position);
    assert!(order(moving, target, ("host", "gone"), true).is_err());
    assert!(
        order(target.roots[0], target, ("host", "2"), false)
            .unwrap()
            .is_none()
    );
}

#[test]
fn activity_distinguishes_approval_from_input_and_limits_from_other_failures() {
    use crate::desk::sidebar::activity::{StatusIndex, WorkspaceActivity};
    let (nav, state, _, _) = fixture(1);
    let ws = &nav.workspaces[0];
    for (wire, title) in [
        (
            json!({"sidebarState":"waitingForUser","actionRequired":true,"actionRequiredKind":"approval"}),
            "Needs Approval",
        ),
        (
            json!({"sidebarState":"waitingForUser","actionRequired":true,"actionRequiredKind":"question"}),
            "Needs Input",
        ),
        (
            json!({"sidebarState":"errored","lastTurnFailure":"usageLimit"}),
            "Usage Limit",
        ),
        (
            json!({"sidebarState":"idle","lastTurnFailure":"error"}),
            "Failed",
        ),
    ] {
        let mut record = json!({"id":"chat","serverId":"host","projectId":"project","title":"Test","harnessId":"codex","createdAt":""});
        record
            .as_object_mut()
            .unwrap()
            .extend(wire.as_object().unwrap().clone());
        let chat: desktop_core::navigation::Session = serde_json::from_value(record).unwrap();
        let status = StatusIndex::default()
            .resolve(WorkspaceActivity::Chat(&chat))
            .unwrap();
        let label = subtitle(&state, ws, Some(status.title()), "Project", false, None);
        assert_eq!(label, format!("{title} · Project · handle-0"));
    }
}

#[test]
fn terminal_activity_respects_the_workspace_status_preference() {
    let (nav, mut state, _, _) = fixture(1);
    let ws = &nav.workspaces[0];
    let label = |state: &ServerState| subtitle(state, ws, Some("Working"), "Project", false, None);
    assert_eq!(label(&state), "Working · Project · handle-0");
    state.row_details.remove(&RowDetail::Status);
    assert_eq!(label(&state), "Project · handle-0");
}

#[test]
fn subtitle_omits_project_heading_duplicate_branch_and_handle_matching_title() {
    let (mut nav, mut state, _, _) = fixture(1);
    let w = &mut nav.workspaces[0];
    state.row_details.insert(RowDetail::Branch);
    assert_eq!(
        subtitle(&state, w, None, "My project", false, Some("handle-0")),
        "My project · handle-0"
    );
    assert_eq!(
        subtitle(&state, w, None, "My project", true, Some("handle-0")),
        "handle-0"
    );
    w.name = w.handle.clone();
    assert_eq!(
        subtitle(&state, w, None, "Project", true, Some("feature")),
        "feature"
    );
    state.row_details.remove(&RowDetail::Branch);
    assert!(subtitle(&state, w, None, "Project", true, Some("feature")).is_empty());
}

#[test]
fn project_copies_share_the_same_repository_heading_and_order_key() {
    let (mut nav, mut state, sections, machine) = fixture(6);
    for project in &mut nav.projects[..2] {
        project.repo_key = Some("github.com/owner/repo".into());
    }
    state.grouping = Grouping::Project;
    let list = Listing::new(&nav, &state, &sections, &machine, PAGE);
    let nested: Vec<_> = list
        .groups
        .iter()
        .filter(|group| group.id.nested())
        .collect();
    assert_eq!(nested.len(), 1);
    assert_eq!(nested[0].id.key(), "project:repo|github.com/owner/repo");
    assert_eq!(ids(nested[0]), ["0", "3", "4", "5"]);
}

#[test]
fn a_draft_alone_keeps_the_list_and_new_chat_available() {
    let (nav, state, _, machine) = fixture(0);
    let sections = Sections::default();
    let list = Listing::build(
        &nav,
        &state,
        &sections,
        &machine,
        Some(PAGE),
        vec![pending("host", 1)],
    );
    assert!(list.new_chat_selected);
    assert_eq!(list.groups.len(), 1);
    let group = &list.groups[0];
    assert_eq!(group.id, Id::List);
    assert!(group.roots.is_empty());
    let mut rows = list.visible_rows(group);
    assert!(matches!(rows.next().unwrap().entry, Entry::Pending(row) if row.title == "Draft 1"));
    assert!(rows.next().is_none());
    assert!(list.destinations().is_empty());
    assert!(list.sections().is_empty());
}

#[test]
fn a_draft_without_a_confirmed_workspace_cannot_replace_a_matching_title_or_uuid() {
    let (mut nav, mut state, _, machine) = fixture(1);
    let draft = pending("host", 7);
    let id = draft.id.to_string();
    nav.workspaces[0].id = id.clone();
    nav.workspaces[0].name = draft.title.clone();
    state.selected = Some(id.clone());
    let sections = Sections::default();
    let list = Listing::build(&nav, &state, &sections, &machine, Some(PAGE), vec![draft]);
    let mut rows = list.visible_rows(&list.groups[0]);
    assert!(matches!(rows.next().unwrap().entry, Entry::Pending(_)));
    let selected = rows.next().unwrap();
    assert!(selected.selected);
    assert!(matches!(selected.entry, Entry::Workspace(ws) if ws.id == id));
    assert!(rows.next().is_none());
}

#[test]
fn a_collapsed_group_or_list_keeps_only_the_selected_draft() {
    let (nav, mut state, _, machine) = fixture(1);
    let sections = Sections::default();
    for (grouping, closed) in [
        (Grouping::Machine, Id::Machine("host".into())),
        (Grouping::Project, Id::Project("project|host|p".into())),
        (Grouping::Project, Id::List),
    ] {
        state.grouping = grouping;
        state.collapsed = [closed.key()].into();
        for workspace in [None, Some("0".to_owned())] {
            let mut selected = pending("host", 1);
            selected.selected = true;
            selected.workspace = workspace;
            let list = Listing::build(
                &nav,
                &state,
                &sections,
                &machine,
                Some(PAGE),
                vec![pending("host", 2), selected],
            );
            assert!(!list.new_chat_selected);
            let group = list.groups.last().unwrap();
            assert_eq!(group.id, closed);
            let mut rows = list.visible_rows(group);
            let kept = rows.next().unwrap();
            assert!(kept.selected);
            assert_eq!(kept.depth, 0);
            assert!(matches!(kept.entry, Entry::Pending(row) if row.id == Uuid::from_u128(1)));
            assert!(rows.next().is_none());
        }
    }
}

mod fleet;
