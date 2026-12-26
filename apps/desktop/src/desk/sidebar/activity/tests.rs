use super::{ActivityIndex, Navigation, Session, WorkspaceActivity};
use serde_json::{from_value, json};

fn fixture() -> Navigation {
    let mut nav = Navigation::default();
    nav.workspaces.push(
        from_value(json!({
            "id":"abc","serverId":"host","projectId":"proj","name":"Build","handle":"build",
            "isArchived":false,"createdAt":""
        }))
        .unwrap(),
    );
    nav.panes.push(from_value(json!({
        "id":"term","workspaceId":"ABC","providerId":"codevisor","paneType":"terminal",
        "title":"Worker","resourceKind":"terminal","resourceId":"tty","terminalActivity":"working",
        "revision":1,"createdAt":""
    })).unwrap());
    nav
}

pub(super) fn chat(id: &str, server: &str, ws: &str, state: &str) -> Session {
    from_value(json!({
        "id":id,"title":"Main","serverId":server,"workspaceId":ws,
        "harnessId":"test","sidebarState":state,"projectId":"proj","createdAt":""
    }))
    .unwrap()
}

fn add_tab(nav: &mut Navigation, id: &str, server: Option<&str>) {
    nav.panes.push(from_value(json!({
        "id":format!("pane-{id}"),"workspaceId":"abc","providerId":"codevisor","paneType":"chat",
        "title":"Chat","resourceKind":"session","resourceId":id,"resourceServerId":server,
        "revision":1,"createdAt":""
    })).unwrap());
}

fn activity(nav: &Navigation) -> WorkspaceActivity<'_> {
    ActivityIndex::new(nav).resolve(&nav.workspaces[0], false, |_, _| None)
}

#[test]
fn only_working_terminals_are_promoted_to_a_chatless_workspace() {
    let mut nav = fixture();
    assert_eq!(activity(&nav).state(), Some("inProgress"));
    use desktop_core::navigation::TerminalActivity::{Blocked, Done, Error, Idle};
    for state in [Some(Done), Some(Blocked), Some(Error), Some(Idle), None] {
        nav.panes[0].terminal_activity = state;
        assert!(matches!(activity(&nav), WorkspaceActivity::Empty));
    }
}

#[test]
fn any_working_tab_counts_until_the_machine_sleeps_or_the_workspace_is_archived() {
    let mut nav = fixture();
    let mut idle = nav.panes[0].clone();
    idle.id = "idle".into();
    idle.terminal_activity = None;
    nav.panes.insert(0, idle);
    let index = ActivityIndex::new(&nav);
    let state = |suspended| {
        index
            .resolve(&nav.workspaces[0], suspended, |_, _| None)
            .state()
    };
    assert_eq!(state(false), Some("inProgress"));
    assert_eq!(state(true), None);
    assert_eq!(state(false), Some("inProgress"));
    assert!(nav.panes[1].terminal_agent_status().is_some());
    nav.workspaces[0].is_archived = true;
    assert!(activity(&nav).state().is_none());
}

#[test]
fn a_working_terminal_never_marks_another_machine_or_workspace_busy() {
    let mut nav = fixture();
    nav.panes[0].resource_server_id = Some("guest".into());
    assert!(activity(&nav).state().is_none());
    nav.panes[0].resource_server_id = None;
    nav.panes[0].workspace_id = "elsewhere".into();
    assert!(activity(&nav).state().is_none());
    nav.panes[0].workspace_id = "abc".into();
    nav.panes[0].provider_id = "plugin:third".into();
    assert!(activity(&nav).state().is_none());
}

#[test]
fn routing_prefers_the_main_chat_then_tabs_then_a_closed_assigned_chat() {
    let mut nav = fixture();
    nav.sessions.push(chat("main", "host", "abc", "idle"));
    nav.sessions
        .push(chat("other", "host", "abc", "waitingForUser"));
    assert_eq!(activity(&nav).state(), Some("idle"));
    add_tab(&mut nav, "OTHER", None);
    assert_eq!(activity(&nav).state(), Some("waitingForUser"));
    nav.workspaces[0].main_session_id = Some("MAIN".into());
    assert_eq!(activity(&nav).state(), Some("idle"));
    nav.sessions[0].workspace_id = Some("different".into());
    assert_eq!(activity(&nav).state(), Some("waitingForUser"));
    nav.sessions[1].is_archived = true;
    assert!(matches!(activity(&nav), WorkspaceActivity::WorkingTerminal));
}

#[test]
fn a_guest_pane_never_borrows_the_hosts_matching_session_id() {
    let mut nav = fixture();
    add_tab(&mut nav, "same", Some("guest"));
    nav.workspaces[0].main_session_id = Some("same".into());
    nav.sessions.push(chat("same", "host", "abc", "errored"));
    let guest = chat("same", "guest", "other", "idle");
    assert!(matches!(activity(&nav), WorkspaceActivity::WorkingTerminal));
    let resolved = ActivityIndex::new(&nav).resolve(&nav.workspaces[0], false, |owner, id| {
        assert_eq!((owner, id), ("guest", "same"));
        Some(&guest)
    });
    assert_eq!(resolved.state(), Some("idle"));
}
