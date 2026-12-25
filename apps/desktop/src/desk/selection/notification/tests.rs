use super::{Chat, Pending};
use crate::desk::workspace::OpenFocus;
use desktop_core::{Client, ConnectionId, navigation::Session};
use serde_json::json;
use std::time::{Duration, Instant};

fn connection() -> ConnectionId {
    Client::worktree(4321, 41, "boot".into())
        .unwrap()
        .connection_id()
}

fn session() -> Session {
    serde_json::from_value(json!({
        "id":"44e030bc-7437-4bb5-a656-d7d31411a2dc",
        "serverId":"mac", "workspaceId":"work", "projectId":"project",
        "title":"Discussion", "harnessId":"h", "createdAt":"2026-06-30"
    }))
    .unwrap()
}

#[test]
fn a_reconnecting_chat_accepts_new_activity_but_never_a_replacement() {
    let owner = connection();
    let mut chat = session();
    let pending = Chat::new(owner, &chat);
    chat.title = "Edited".into();
    chat.unread_count = 2;
    assert!(pending.matches(owner, &chat));
    assert!(!pending.matches(connection(), &chat));
    for change in [
        |s: &mut Session| s.id.push('x'),
        |s: &mut Session| s.created_at.push('x'),
        |s: &mut Session| s.project_id.push('x'),
        |s: &mut Session| s.workspace_id = None,
    ] {
        let mut replaced = chat.clone();
        change(&mut replaced);
        assert!(!pending.matches(owner, &replaced));
    }
}

#[test]
fn only_the_notified_connection_can_consume_the_click_and_only_once() {
    let now = Instant::now();
    let source = connection();
    let mut focus = OpenFocus::default();
    let mut held = Some(Pending::new(
        Chat::new(source, &session()),
        focus.begin(None),
        now,
    ));
    assert!(Pending::take(&mut held, connection(), now).is_none());
    assert!(Pending::take(&mut held, source, now).is_some());
    assert!(Pending::take(&mut held, source, now).is_none());
}

#[test]
fn old_clicks_do_not_take_focus_after_a_prolonged_outage() {
    let now = Instant::now();
    let source = connection();
    let mut held = Some(Pending::new(
        Chat::new(source, &session()),
        OpenFocus::default().begin(None),
        now,
    ));
    assert!(Pending::take(&mut held, source, now + Duration::from_secs(300)).is_none());
    assert!(held.is_none());
}

#[test]
fn editing_a_fresh_draft_supersedes_the_waiting_notification() {
    use crate::{desk::selection::Selection, profile::sidebar::Mode};
    let pending = Pending::new(
        Chat::new(connection(), &session()),
        OpenFocus::default().begin(None),
        Instant::now(),
    );
    let selection = Selection {
        notification: Some(pending),
        ..Default::default()
    };
    assert!(selection.home_edit(Mode::Code));
    assert!(!selection.home_edit(Mode::Bots));
}
