use super::{
    ActivityIndex,
    LeadingIcon::{self, Harness, Indicator, Symbol},
    Navigation, Session, Status, StatusIndex, WorkspaceActivity,
};
use desktop_core::navigation::{
    ActionRequiredKind,
    AgentPaneStatus::{Error, Unread, Working},
    TurnFailure,
};
use serde_json::{from_value, json};

pub(in crate::desk::sidebar) fn fixture() -> Navigation {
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

pub(in crate::desk::sidebar) fn chat(id: &str, server: &str, ws: &str, state: &str) -> Session {
    from_value(json!({
        "id":id,"title":"Main","serverId":server,"workspaceId":ws,
        "harnessId":"test","sidebarState":state,"projectId":"proj","createdAt":""
    }))
    .unwrap()
}

pub(in crate::desk::sidebar) fn add_tab(nav: &mut Navigation, id: &str, server: Option<&str>) {
    nav.panes.push(from_value(json!({
        "id":format!("pane-{id}"),"workspaceId":"abc","providerId":"codevisor","paneType":"chat",
        "title":"Chat","resourceKind":"session","resourceId":id,"resourceServerId":server,
        "revision":1,"createdAt":""
    })).unwrap());
}

fn activity(nav: &Navigation) -> WorkspaceActivity<'_> {
    ActivityIndex::new(nav).resolve(&nav.workspaces[0], false, |_, _| None)
}

fn presentation(session: &Session) -> (Option<Status>, LeadingIcon<&str>) {
    let activity = WorkspaceActivity::Chat(session);
    let status = StatusIndex::default().resolve(activity);
    (status, activity.leading_icon(status))
}

#[test]
fn waiting_for_user_needs_an_actual_request_before_replacing_the_chat_icon() {
    let mut session = chat("main", "host", "abc", "waitingForUser");
    session.action_required_kind = Some(ActionRequiredKind::Approval);
    assert_eq!(presentation(&session), (None, Harness("test")));

    session.has_unread_error = true;
    session.action_required = true;
    for (kind, status) in [
        (ActionRequiredKind::Approval, Status::Approval),
        (ActionRequiredKind::Question, Status::Input),
    ] {
        session.action_required_kind = Some(kind);
        assert_eq!(presentation(&session), (Some(status), Symbol(status)));
    }
}

#[test]
fn unread_errors_use_a_dot_until_a_known_turn_failure_replaces_it() {
    let mut session = chat("main", "host", "abc", "errored");
    assert_eq!(presentation(&session), (None, Harness("test")));

    session.has_unread_error = true;
    assert_eq!(presentation(&session), (None, Indicator(Error)));
    session.unread_count = 1;
    session.last_turn_failure = Some(TurnFailure::Unknown);
    assert_eq!(presentation(&session), (None, Indicator(Error)));

    for (failure, status) in [
        (TurnFailure::Error, Status::Failed),
        (TurnFailure::UsageLimit, Status::Limited),
    ] {
        session.last_turn_failure = Some(failure);
        assert_eq!(presentation(&session), (Some(status), Symbol(status)));
    }
}

#[test]
fn unread_count_controls_the_dot_even_when_the_sidebar_state_disagrees() {
    let mut session = chat("main", "host", "abc", "unread");
    assert_eq!(presentation(&session), (None, Harness("test")));

    session.sidebar_state = "idle".into();
    session.unread_count = 2;
    assert_eq!(presentation(&session), (None, Indicator(Unread)));
}

#[test]
fn waiting_yields_only_to_a_visible_unread_count() {
    let mut session = chat("main", "host", "abc", "unread");
    for (count, error, expected) in [
        (0, false, Symbol(Status::Waiting)),
        (0, true, Symbol(Status::Waiting)),
        (1, false, Indicator(Unread)),
        (1, true, Indicator(Error)),
    ] {
        session.unread_count = count;
        session.has_unread_error = error;
        let activity = WorkspaceActivity::Chat(&session);
        assert_eq!(activity.leading_icon(Some(Status::Waiting)), expected);
    }
}

#[test]
fn setup_takes_priority_over_new_messages_but_keeps_the_unread_error_dot() {
    let mut session = chat("main", "host", "abc", "idle");
    session.unread_count = 1;
    for (error, expected) in [(false, Working), (true, Error)] {
        session.has_unread_error = error;
        let activity = WorkspaceActivity::Chat(&session);
        assert_eq!(
            activity.leading_icon(Some(Status::SettingUp)),
            Indicator(expected)
        );
    }
}

#[test]
fn quiet_children_keep_work_visible_but_suppress_unread_indicators_until_detached() {
    let mut session = chat("helper", "host", "abc", "inProgress");
    session.created_by_agent_id = Some("main".into());
    session.created_by_agent_machine_id = Some("host".into());
    session.has_unread_error = true;
    session.unread_count = 1;
    assert_eq!(
        presentation(&session),
        (Some(Status::Working(None)), Indicator(Working))
    );

    session.sandbox_suspended = true;
    assert_eq!(presentation(&session), (None, Harness("test")));
    assert_eq!(
        WorkspaceActivity::Chat(&session).leading_icon(Some(Status::Waiting)),
        Symbol(Status::Waiting)
    );

    session.is_detached = true;
    assert_eq!(presentation(&session), (None, Indicator(Error)));
    session.sandbox_suspended = false;
    assert_eq!(
        presentation(&session),
        (Some(Status::Working(None)), Indicator(Error))
    );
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
