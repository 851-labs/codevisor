use super::*;

fn connection() -> ConnectionId {
    desktop_core::Client::new("http://127.0.0.1:1234", None)
        .unwrap()
        .connection_id()
}

fn row(workspace: &str, pane: &str) -> Visit {
    static ID: std::sync::OnceLock<ConnectionId> = std::sync::OnceLock::new();
    Visit {
        connection: *ID.get_or_init(connection),
        row: Row::Workspace {
            target: Destination {
                workspace: workspace.into(),
                pane: pane.into(),
            },
            archived: false,
        },
    }
}

fn launch(connection: ConnectionId, id: Uuid) -> Visit {
    Visit {
        connection,
        row: Row::Pending(id),
    }
}

#[test]
fn launch_ids_are_distinct_from_workspace_ids_and_scoped_to_the_initiating_connection() {
    let id = Uuid::from_u128(7);
    let workspace = row(&id.to_string(), "main");
    let local = launch(workspace.connection, id);
    let peer = launch(connection(), id);
    let mut history = History::default();
    for visit in [&workspace, &local, &local, &peer] {
        history.visit(Some(visit.clone()));
    }
    assert_eq!(history.visits, [workspace, local, peer]);
}

#[test]
fn reopening_a_pending_launch_keeps_forward_and_skips_finished_launches_both_ways() {
    let window = WindowHistory::default();
    let owner = connection();
    let first = launch(owner, Uuid::from_u128(1));
    let finished = Uuid::from_u128(2);
    let last = launch(owner, Uuid::from_u128(3));
    for visit in [first.clone(), launch(owner, finished), last.clone()] {
        window.0.borrow_mut().visit(Some(visit));
    }
    let nav = Navigation::default();
    let available = |visit: &Visit| {
        visit
            .row
            .resolve("server", &nav, |id| id != finished, |_, _| false)
            .is_some()
    };
    for (back, index, expected) in [(true, 0, first), (false, 2, last)] {
        assert_eq!(window.0.borrow().index(back, available), Some(index));
        let request = window.0.borrow().selection(index);
        window.reopen(index, &request, || {
            assert_eq!(request.visit.row, expected.row);
            window.0.borrow_mut().visit(Some(expected));
            true
        });
        assert_eq!(window.0.borrow().position, Some(index));
    }
    assert_eq!(window.0.borrow().visits.len(), 3);
}

#[test]
fn failed_or_superseded_peer_selections_do_not_move_the_cursor() {
    let window = WindowHistory::default();
    window
        .0
        .borrow_mut()
        .visit(Some(launch(connection(), Uuid::from_u128(1))));
    window.0.borrow_mut().visit(Some(row("current", "main")));
    let failed = window.0.borrow().selection(0);
    window.reopen(0, &failed, || false);
    assert_eq!(window.0.borrow().position, Some(1));

    let queued = window.0.borrow().selection(0);
    window.0.borrow_mut().visit(Some(row("newer", "main")));
    window.reopen(0, &queued, || panic!("stale history changed desks"));
    assert_eq!(window.0.borrow().position, Some(2));
}

#[test]
fn matching_workspace_ids_on_two_connections_are_distinct_and_switching_skips_the_previous_selection()
 {
    let mut history = History::default();
    let first = row("same", "main");
    let mut second = first.clone();
    second.connection = connection();
    history.visit(Some(first.clone()));
    history.switching = true;
    history.visit(Some(row("intermediate", "main")));
    history.switching = false;
    history.visit(Some(second.clone()));
    assert_eq!(history.visits, [first, second]);
    history.visit(None);
    assert_eq!(history.index(true, |_| true), Some(1));
    assert_eq!(
        history.index(true, |item| item.connection
            == row("same", "main").connection),
        Some(0)
    );
}

#[test]
fn returning_to_a_workspace_reopens_its_last_split_without_losing_forward() {
    let mut history = History::default();
    history.visit(Some(row("start", "main")));
    history.visit(Some(row("one", "main")));
    history.visit(Some(row("one", "terminal")));
    history.visit(Some(row("two", "main")));
    assert_eq!(history.visits.len(), 3);
    history.position = history.index(true, |_| true);
    assert_eq!(
        history.visits[history.position.unwrap()],
        row("one", "terminal")
    );
    history.visit(Some(row("one", "file")));
    assert_eq!(history.index(false, |_| true), Some(2));
    history.visit(Some(row("three", "main")));
    assert!(history.index(false, |_| true).is_none());
    assert_eq!(history.visits[1], row("one", "file"));
    assert_eq!(history.visits[2], row("three", "main"));
}

#[test]
fn history_skips_unavailable_targets_in_both_directions_and_after_leaving() {
    let mut h = History::default();
    h.visit(Some(row("start", "main")));
    h.visit(Some(row("closed", "tool")));
    h.visit(Some(row("open", "main")));
    h.visit(None);
    let valid = |s: &Visit| *s != row("closed", "tool");
    assert_eq!(h.index(true, valid), Some(2));
    assert!(h.index(false, valid).is_none());
    h.position = Some(2);
    assert_eq!(h.index(true, valid), Some(0));
    h.position = Some(0);
    assert_eq!(h.index(false, valid), Some(2));
    assert!(h.index(false, |_| false).is_none());
    h.visit(None);
    assert_eq!(h.visits, [row("start", "main")]);
}

#[test]
fn active_and_archived_destinations_are_distinct_and_history_is_bounded() {
    let mut h = History::default();
    for n in 0..LIMIT + 4 {
        h.visit(Some(row(&n.to_string(), "main")));
    }
    let mut archived = h.visits.last().unwrap().clone();
    let Row::Workspace { archived: flag, .. } = &mut archived.row else {
        unreachable!()
    };
    *flag = true;
    h.visit(Some(archived));
    assert_eq!(h.visits.len(), LIMIT);
    assert_eq!(h.visits[0], row("5", "main"));
    assert_eq!(h.position, Some(LIMIT - 1));
}

fn bot_navigation() -> Navigation {
    serde_json::from_value(serde_json::json!({
        "eventCursor":1,
        "projects":[{"id":"project","name":"Cedar","locations":[],"isBot":true}],
        "workspaces":[{"id":"workspace","serverId":"home","projectId":"project","name":"Cedar",
            "mainSessionId":"session","handle":"cedar","createdAt":"now","isArchived":false}],
        "panes":[{"id":"main","workspaceId":"workspace","providerId":"codevisor","paneType":"chat",
            "title":"Cedar","resourceKind":"session","resourceId":"session","revision":1,"createdAt":"now"}],
        "sessions":[],"checkouts":[]
    })).unwrap()
}

#[test]
fn history_never_reopens_a_code_workspace_as_a_bot() {
    let nav = bot_navigation();
    let visit = row("workspace", "main");
    assert!(
        visit
            .row
            .resolve("home", &nav, |_| false, |_, _| true)
            .is_none()
    );
}

fn bot(id: &str, connection: ConnectionId) -> Visit {
    Visit {
        connection,
        row: Row::Bot {
            id: id.into(),
            session: "session".into(),
            workspace: "workspace".into(),
        },
    }
}

#[test]
fn returning_to_a_bot_uses_its_current_primary_and_checks_its_ownership() {
    let mut nav = bot_navigation();
    let visit = bot("cedar", connection());
    let target = |server: &str, nav: &Navigation, live_id: &str| match visit.row.resolve(
        server,
        nav,
        |_| false,
        |id, session| id == live_id && session == "session",
    ) {
        Some(Reopen::Bot(dest)) => Some(dest.pane),
        _ => None,
    };
    assert_eq!(target("home", &nav, "cedar").as_deref(), Some("main"));
    assert!(target("peer", &nav, "cedar").is_none());
    assert!(target("home", &nav, "willow").is_none());
    nav.panes[0].id = "reopened".into();
    assert_eq!(target("home", &nav, "cedar").as_deref(), Some("reopened"));
    nav.panes[0].resource_server_id = Some("peer".into());
    assert!(target("home", &nav, "cedar").is_none());
    nav.panes[0].resource_server_id = None;
    nav.panes.push(nav.panes[0].clone());
    assert!(target("home", &nav, "cedar").is_none());
    nav.panes.pop();
    nav.workspaces[0].is_archived = true;
    assert!(target("home", &nav, "cedar").is_none());
    nav.workspaces[0].is_archived = false;
    nav.workspaces[0].main_session_id = Some("replacement".into());
    nav.panes[0].resource_id = Some("replacement".into());
    assert!(target("home", &nav, "cedar").is_none());
}

#[test]
fn navigating_inside_a_bot_preserves_forward_but_a_different_bot_starts_a_new_path() {
    let window = WindowHistory::default();
    let code = row("workspace", "main");
    let cedar = bot("cedar", code.connection);
    let willow = bot("willow", code.connection);
    let peer = bot("willow", connection());
    for visit in [&code, &cedar, &cedar, &willow, &peer] {
        window.0.borrow_mut().visit(Some(visit.clone()));
    }
    assert_eq!(window.0.borrow().visits.len(), 4);
    let request = window.0.borrow().selection(1);
    window.reopen(1, &request, || {
        window.0.borrow_mut().visit(Some(cedar.clone()));
        true
    });
    let mut h = window.0.borrow_mut();
    assert_eq!(h.index(true, |_| true), Some(0));
    assert_eq!(h.index(false, |_| true), Some(2));
    assert_eq!(h.index(false, |v| *v != willow), Some(3));
    h.visit(Some(bot("other", code.connection)));
    assert_eq!(h.index(false, |_| true), None);
    assert_eq!(h.visits.len(), 3);
}

#[test]
fn history_reopens_an_archived_helper_only_while_it_remains_archived() {
    let mut nav = crate::desk::archived::archived_helper();
    let entry = Row::Workspace {
        target: Destination {
            workspace: "workspace".into(),
            pane: "main".into(),
        },
        archived: true,
    };
    let resolves = |server, nav: &Navigation| {
        matches!(
            entry.resolve(server, nav, |_| false, |_, _| false),
            Some(Reopen::Workspace(target)) if target.pane == "main"
        )
    };
    assert!(resolves("home", &nav));
    assert!(!resolves("other", &nav));
    nav.workspaces[1].is_archived = false;
    assert!(!resolves("home", &nav));
}

#[test]
fn a_pane_replacement_preserves_visit_order_and_invalidates_earlier_history_commands() {
    let shared = WindowHistory::default();
    let first = row("code", "old");
    let other = row("other", "old");
    let mut guest = first.clone();
    guest.connection = connection();
    let mut archived = first.clone();
    if let Row::Workspace { archived, .. } = &mut archived.row {
        *archived = true;
    }
    let mut history = shared.0.borrow_mut();
    history.visits = vec![
        first.clone(),
        guest.clone(),
        other.clone(),
        archived.clone(),
        first.clone(),
    ];
    history.position = Some(2);
    let before = history.selection(0);
    drop(history);
    shared.replace_pane(first.connection, "code", "old", "new");
    let history = shared.0.borrow();
    let current = row("code", "new");
    assert_eq!(
        history.visits,
        [current.clone(), guest, other, archived, current]
    );
    assert_eq!(history.position, Some(2));
    assert!(!before.current(&history));
}
