use super::*;
use serde_json::{Value, from_value};

fn session(extra: Value) -> Value {
    let mut value = json!({"id":"chat","serverId":"mac","title":"Test","createdAt":"now","projectId":"folder","harnessId":"dev","workspaceId":"home"});
    value
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    value
}

fn snapshot(extra: Value) -> Snapshot {
    Snapshot {
        projects: vec![
            from_value(json!({"id":"bot","isBot":true,"name":"Bot","locations":[]})).unwrap(),
        ],
        event_cursor: 8,
        sessions: vec![from_value(session(extra)).unwrap()],
        ..Snapshot::default()
    }
}

fn change(extra: Value) -> Delta {
    from_value(json!({"eventCursor":10,"sessions":[session(extra)],"projects":[],"workspaces":[],"panes":[],"checkouts":[],"deleted":[]})).unwrap()
}

#[test]
fn ordinary_status_updates_advance_the_cursor_with_equivalent_bot_ownership() {
    let machine = machine();
    let id = connection();
    let mut nav = snapshot(json!({}));
    let mut before = BotNavigation::from_verified(id, &machine, &nav).unwrap();
    let edit = change(json!({"title":"Renamed","sidebarState":"waitingForUser","unreadCount":2}));
    assert!(!before.advance_if_unchanged(connection(), &machine, &nav, &edit));
    assert!(before.advance_if_unchanged(id, &machine, &nav, &edit));
    assert_eq!(before.cursor, 10);
    nav.apply(edit);
    let full = BotNavigation::from_verified(id, &machine, &nav).unwrap();
    assert!(full.data == before.data);
    assert!(!before.advance_if_unchanged(id, &machine, &nav, &change(json!({}))));
}

#[test]
fn owner_agent_and_bot_updates_invalidate_in_both_directions() {
    for field in [
        json!({"id":"other"}),
        json!({"id":"CHAT"}),
        json!({"workspaceId":"other"}),
        json!({"serverId":"linux"}),
        json!({"projectId":"BOT"}),
        json!({"latestBotMessage":{"text":"Reply","attachmentNames":[]}}),
        json!({"createdByAgentId":"owner","sidebarState":"inProgress"}),
    ] {
        assert!(!unchanged_session(
            &snapshot(json!({})),
            &change(field.clone())
        ));
        assert!(!unchanged_session(&snapshot(field), &change(json!({}))));
    }
    assert!(!unchanged_session(
        &snapshot(json!({"projectId":"BOT"})),
        &change(json!({"projectId":"BOT","sidebarState":"inProgress"}))
    ));
}

#[test]
fn new_duplicate_or_ambiguous_sessions_require_a_full_refresh() {
    let mut nav = snapshot(json!({}));
    let update = change(json!({}));
    assert!(!unchanged_session(&Snapshot::default(), &update));
    nav.sessions.push(nav.sessions[0].clone());
    assert!(!unchanged_session(&nav, &update));
    nav.sessions[1].id = "CHAT".into();
    assert!(!unchanged_session(&nav, &update));
    let batch=from_value(json!({"eventCursor":11,"sessions":[session(json!({}))],"projects":[],"workspaces":[],"panes":[],"checkouts":[],"deleted":[{"table":"sessions","id":"other"}]})).unwrap();
    assert!(!unchanged_session(&snapshot(json!({})), &batch));
}
