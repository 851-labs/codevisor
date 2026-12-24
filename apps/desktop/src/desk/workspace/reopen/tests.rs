mod subagents;

use super::*;
use crate::layout::Direction;
use desktop_core::navigation::{Navigation, Session};
use serde_json::json;

fn workspace(id: &str) -> Workspace {
    serde_json::from_value(json!({
        "id":id, "serverId":"host", "projectId":"project", "name":"Workspace",
        "handle":"work", "isArchived":false, "createdAt":"", "mainSessionId":"main"
    }))
    .unwrap()
}

fn terminal(id: &str, workspace: &str) -> Pane {
    serde_json::from_value(json!({
        "id":id, "workspaceId":workspace, "title":"Terminal", "providerId":"codevisor",
        "paneType":"terminal", "revision":1, "createdAt":"", "resourceKind":"terminal",
        "resourceId":"old-pty", "resourceServerId":"host", "checkoutId":"checkout"
    }))
    .unwrap()
}

fn layout(ids: &[&str]) -> Layout {
    let mut layout = Layout::default();
    layout.reconcile(ids.iter().copied());
    layout
}

fn closed(id: &str, workspace: &str) -> ClosedPane {
    ClosedPane::record(&terminal(id, workspace), &layout(&[id])).unwrap()
}

#[test]
fn reopened_panes_follow_a_moved_split_and_survive_server_refresh() {
    let mut layout = layout(&["first", "original", "gone", "last"]);
    layout.group("gone", "original", Direction::Right);
    let closed = ClosedPane::record(&terminal("gone", "w"), &layout).unwrap();
    layout.reconcile(["first", "original", "last"]);
    layout
        .reorder(vec!["original".into(), "first".into(), "last".into()])
        .unwrap();
    layout.reconcile(["first", "original", "last", "new"]);
    closed.place(&mut layout, "new");
    layout.reconcile(["first", "original", "last", "new"]);
    assert_eq!(
        layout.tabs.iter().map(Tree::first).collect::<Vec<_>>(),
        ["original", "new", "first", "last"]
    );
}

#[test]
fn a_removed_tab_returns_at_its_previous_index_clamped_to_the_current_length() {
    let original = layout(&["first", "second", "gone", "last"]);
    let closed = ClosedPane::record(&terminal("gone", "w"), &original).unwrap();
    let mut full = layout(&["new", "first", "second", "last"]);
    closed.place(&mut full, "new");
    assert_eq!(full.tabs[2].first(), "new");
    let mut shorter = layout(&["new", "first"]);
    closed.place(&mut shorter, "new");
    assert_eq!(shorter.tabs[1].first(), "new");
}

#[test]
fn restoring_a_missing_or_already_grouped_pane_leaves_the_layout_alone() {
    let mut layout = layout(&["first", "second", "new"]);
    layout.group("new", "second", Direction::Left);
    let original = layout.clone();
    let closed = closed("gone", "w");
    closed.place(&mut layout, "missing");
    closed.place(&mut layout, "new");
    assert_eq!(layout, original);
}

#[test]
fn terminals_reopen_in_the_same_checkout_without_reusing_the_closing_pty() {
    let payload = closed("gone", "w").tab().body();
    assert_eq!(payload["checkoutId"], "checkout");
    assert_eq!(payload["resourceServerId"], "host");
    assert_ne!(payload["resourceId"], "old-pty");
    assert!(Uuid::parse_str(payload["resourceId"].as_str().unwrap()).is_ok());
}

#[test]
fn each_workspace_keeps_its_own_twenty_most_recent_closes() {
    let mut history = Vec::new();
    for n in 0..23 {
        closed(&format!("a{n}"), "a").remember(&mut history);
        closed(&format!("b{n}"), "b").remember(&mut history);
    }
    let a = workspace("A");
    let b = workspace("b");
    for ws in [&a, &b] {
        for n in (3..23).rev() {
            let index = latest(&history, ws, "host").unwrap();
            let saved = history.remove(index);
            assert_eq!(saved.pane.id, format!("{}{n}", ws.id.to_ascii_lowercase()));
        }
        assert_eq!(latest(&history, ws, "host"), None);
    }
    assert!(history.is_empty());
}

#[test]
fn late_close_replies_and_failed_reopens_keep_the_original_close_order() {
    let mut history = Vec::new();
    let first = closed("first", "w");
    let second = closed("second", "w");
    second.remember(&mut history);
    first.remember(&mut history);
    let ws = workspace("w");
    let index = latest(&history, &ws, "host").unwrap();
    let retry = history.remove(index);
    assert_eq!(retry.pane.id, "second");
    closed("last", "w").remember(&mut history);
    retry.remember(&mut history);
    assert_eq!(
        history
            .iter()
            .map(|item| item.pane.id.as_str())
            .collect::<Vec<_>>(),
        ["first", "second", "last"]
    );
}

#[test]
fn archived_and_foreign_workspaces_cannot_pop_history() {
    let history = [closed("gone", "w")];
    let mut ws = workspace("w");
    assert_eq!(latest(&history, &ws, "other"), None);
    ws.is_archived = true;
    assert_eq!(latest(&history, &ws, "host"), None);
    ws.is_archived = false;
    assert_eq!(latest(&history, &ws, "host"), Some(0));
}

fn pane(id: &str, workspace: &str, server: Option<&str>) -> Pane {
    serde_json::from_value(json!({
        "id":id, "workspaceId":workspace, "title":"Chat", "providerId":"codevisor",
        "paneType":"chat", "revision":1, "createdAt":"", "resourceKind":"session",
        "resourceId":"side", "resourceServerId":server
    }))
    .unwrap()
}

fn session(server: &str, workspace: Option<&str>) -> Session {
    serde_json::from_value(json!({
        "id":"SIDE", "serverId":server, "projectId":"project", "workspaceId":workspace,
        "title":"Chat", "harnessId":"h", "createdAt":""
    }))
    .unwrap()
}

fn host() -> Navigation {
    Navigation {
        workspaces: vec![workspace("w"), workspace("other")],
        sessions: vec![session("host", Some("w"))],
        ..Default::default()
    }
}

fn local_target(saved: &Pane, nav: &Navigation, tabs: &[&str]) -> Option<Target> {
    chat::Chat::new(saved, "host")?.resolve(
        &nav.workspaces[0],
        &layout(tabs),
        nav,
        ("host", nav),
        [],
    )
}

#[test]
fn chat_history_requires_a_bound_session_and_a_live_leaf() {
    let layout = layout(&["open"]);
    let mut chat = pane("open", "w", None);
    assert!(ClosedPane::record(&chat, &layout).is_some());
    chat.resource_id = None;
    assert!(ClosedPane::record(&chat, &layout).is_none());
    chat.resource_id = Some("  ".into());
    assert!(ClosedPane::record(&chat, &layout).is_none());
    chat.resource_id = Some("side".into());
    chat.resource_kind = Some("tool".into());
    assert!(ClosedPane::record(&chat, &layout).is_none());
    assert!(ClosedPane::record(&pane("gone", "w", None), &layout).is_none());
}

#[test]
fn an_implicit_or_explicit_host_selects_only_the_matching_live_workspace_split() {
    for (saved, current) in [(None, Some("host")), (Some("host"), None)] {
        let saved = pane("closed", "w", saved);
        let mut nav = host();
        nav.panes = vec![
            pane("elsewhere", "other", saved.resource_server_id.as_deref()),
            pane("guest", "w", Some("guest")),
            pane("live", "w", current),
        ];
        nav.panes[2].resource_id = Some("SIDE".into());
        let mut layout = layout(&["guest", "main", "live"]);
        layout.group("live", "main", Direction::Right);
        let chat = chat::Chat::new(&saved, "host").unwrap();
        assert_eq!(
            chat.resolve(&nav.workspaces[0], &layout, &nav, ("host", &nav), []),
            Some(Target::Select("live".into()))
        );
    }
}

#[test]
fn matching_chats_follow_tab_order_even_when_the_snapshot_lists_them_in_reverse() {
    let saved = pane("closed", "w", None);
    let mut nav = host();
    nav.panes = vec![pane("last", "w", None), pane("first", "w", Some("host"))];
    assert_eq!(
        local_target(&saved, &nav, &["first", "last"]),
        Some(Target::Select("first".into()))
    );
}

#[test]
fn a_reply_for_a_different_chat_cannot_take_the_saved_tab_position() {
    let saved = pane("closed", "w", Some("host"));
    let closed = ClosedPane::record(&saved, &layout(&["closed"])).unwrap();
    let mut restored = pane("new", "w", None);
    assert!(closed.accepts(&restored, "host"));
    assert!(!closed.accepts(&pane("new", "other", None), "host"));
    assert!(!closed.accepts(&pane("new", "w", Some("guest")), "host"));
    restored.resource_id = Some("different".into());
    assert!(!closed.accepts(&restored, "host"));
}

#[test]
fn a_moved_conflicting_or_unmounted_chat_is_never_reassigned() {
    let saved = pane("closed", "w", None);
    let mut nav = host();
    assert_eq!(local_target(&saved, &nav, &["main"]), Some(Target::Create));
    for open in [
        pane("live", "other", None),
        pane("live", "w", Some("other-host")),
        pane("stale", "w", Some("host")),
    ] {
        nav.panes = vec![open];
        assert_eq!(local_target(&saved, &nav, &["main", "live"]), None);
    }
    nav.panes.clear();
    nav.sessions[0].workspace_id = Some("other".into());
    assert_eq!(local_target(&saved, &nav, &["main"]), None);
    nav.sessions[0].workspace_id = None;
    nav.workspaces[1].main_session_id = Some("side".into());
    assert_eq!(local_target(&saved, &nav, &["main"]), None);
}

#[test]
fn a_stale_pane_id_cannot_redirect_selection_to_another_workspace() {
    let saved = pane("closed", "w", None);
    let mut nav = host();
    nav.panes = vec![terminal("LIVE", "other"), pane("live", "w", None)];
    assert_eq!(local_target(&saved, &nav, &["live"]), None);
}

#[test]
fn missing_archived_and_wrong_machine_sessions_are_skipped() {
    let saved = pane("closed", "w", None);
    let mut nav = host();
    nav.panes.push(pane("live", "w", None));
    nav.sessions[0].is_archived = true;
    assert_eq!(local_target(&saved, &nav, &["live"]), None);
    nav.sessions[0] = session("another", Some("w"));
    assert_eq!(local_target(&saved, &nav, &["live"]), None);
    nav.sessions.clear();
    assert_eq!(local_target(&saved, &nav, &["live"]), None);
}

#[test]
fn guest_reopen_requires_the_original_machine_and_preserves_its_resource() {
    let saved = pane("closed", "w", Some("peer"));
    let record = ClosedPane::record(&saved, &layout(&["closed"])).unwrap();
    let mut nav = host();
    let owner = Navigation {
        sessions: vec![session("peer", None)],
        ..Default::default()
    };
    let chat = chat::Chat::new(&saved, "host").unwrap();
    let layout = layout(&["main", "guest"]);
    let resolve = |nav: &Navigation, server| {
        chat.resolve(&nav.workspaces[0], &layout, nav, (server, &owner), [])
    };
    assert_eq!(resolve(&nav, "peer"), None);
    nav.sessions.clear();
    assert_eq!(resolve(&nav, "host"), None);
    assert_eq!(resolve(&nav, "Peer"), None);
    assert_eq!(resolve(&nav, "peer"), Some(Target::Create));
    let body = record.tab().body();
    assert_eq!(body["resourceServerId"], "peer");
    assert_eq!(body["resourceId"], "side");
    nav.panes.push(pane("guest", "w", Some("peer")));
    assert_eq!(resolve(&nav, "peer"), Some(Target::Select("guest".into())));
}

#[test]
fn a_peer_showing_this_chat_blocks_creation_but_an_unrelated_session_id_collision_does_not() {
    let saved = pane("closed", "w", None);
    let chat = chat::Chat::new(&saved, "host").unwrap();
    let nav = host();
    let mut peer = Navigation::default();
    let resolve = |remote: &Navigation| {
        chat.resolve(
            &nav.workspaces[0],
            &layout(&["main"]),
            &nav,
            ("host", &nav),
            [("remote", remote)],
        )
    };
    peer.panes.push(pane("live", "elsewhere", None));
    assert_eq!(resolve(&peer), Some(Target::Create));
    peer.panes[0].resource_server_id = Some("host".into());
    assert_eq!(resolve(&peer), None);
}
