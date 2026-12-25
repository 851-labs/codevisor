use super::*;
use desktop_notifications::ChatAttentionKind::{ActionRequired, Finished};
use serde_json::json;

const ID: &str = "1fb338e3-20f8-487a-999b-ed17d3c89f21";
const MACHINE: &str = "host";

fn session() -> Session {
    serde_json::from_value(json!({"id":ID,"serverId":MACHINE,"title":"Test","projectId":"project","harnessId":"h","createdAt":"","latestAttentionSequence":7,"lastSeenAttentionSequence":7})).unwrap()
}

fn navigation(chat: &Session) -> Navigation {
    Navigation {
        sessions: vec![chat.clone()],
        ..Default::default()
    }
}

fn updates(before: &Session, after: &Session) -> Vec<Change> {
    changes(
        Origin::Live,
        MACHINE,
        &navigation(before),
        std::slice::from_ref(after),
    )
}

#[test]
fn first_observations_manual_unread_and_repeated_messages_stay_quiet() {
    let old = session();
    let mut next = old.clone();
    next.unread_count = 1;
    next.sidebar_state = "unread".into();
    assert!(updates(&old, &next).is_empty());
    next.latest_attention_sequence = Some(8);
    let incoming = std::slice::from_ref(&next);
    assert!(changes(Origin::Live, MACHINE, &Navigation::default(), incoming).is_empty());
    assert!(changes(Origin::Snapshot, MACHINE, &navigation(&old), incoming).is_empty());
    assert_eq!(
        updates(&old, &next),
        [Change::Announce(ID.into(), Finished)]
    );
    let mut repeat = next.clone();
    repeat.latest_attention_sequence = Some(9);
    repeat.unread_count = 2;
    assert!(updates(&next, &repeat).is_empty());
    repeat.latest_attention_sequence = None;
    assert!(updates(&old, &repeat).is_empty());
}

#[test]
fn a_new_error_or_question_has_priority_and_partial_reads_preserve_the_banner() {
    let quiet = session();
    for question in [false, true] {
        let mut pending = quiet.clone();
        pending.action_required = question;
        pending.has_unread_error = !question;
        pending.unread_count = 1;
        pending.latest_attention_sequence = Some(8);
        assert_eq!(
            updates(&quiet, &pending),
            [Change::Announce(ID.into(), ActionRequired)]
        );
        let mut partial = pending.clone();
        partial.unread_count = 0;
        assert!(updates(&pending, &partial).is_empty());
        assert_eq!(updates(&partial, &quiet), [Change::Clear(ID.into())]);
        assert_eq!(
            changes(
                Origin::Snapshot,
                MACHINE,
                &navigation(&partial),
                std::slice::from_ref(&quiet)
            ),
            [Change::Clear(ID.into())]
        );
    }
}

#[test]
fn batch_comparison_matches_machine_and_uuid_and_ignores_unknown_sessions() {
    let old = session();
    let mut next = old.clone();
    next.id = ID.to_uppercase();
    next.has_unread_error = true;
    let expected = [Change::Announce(next.id.clone(), ActionRequired)];
    assert_eq!(updates(&old, &next), expected);
    let mut incoming = vec![next];
    for i in 1..=8 {
        incoming.push(Session {
            id: Uuid::from_u128(i).to_string(),
            action_required: true,
            ..old.clone()
        });
    }
    let compare = |before: &Session, rows: &[Session]| {
        changes(Origin::Live, MACHINE, &navigation(before), rows)
    };
    assert_eq!(compare(&old, &incoming), expected);
    let wrong = Session {
        server_id: Some("peer".into()),
        ..old.clone()
    };
    assert!(compare(&wrong, &incoming).is_empty());
    incoming[0].server_id = wrong.server_id;
    assert!(compare(&old, &incoming).is_empty());
}

#[test]
fn an_archive_in_the_same_update_suppresses_a_new_notification() {
    let mut nav = navigation(&session());
    assert!(available(MACHINE, &nav, ID).is_some());
    nav.apply(serde_json::from_value(json!({
        "eventCursor":2,"projects":[],"panes":[],"checkouts":[],"deleted":[],
        "sessions":[{"id":ID,"serverId":MACHINE,"title":"Test","projectId":"project","harnessId":"h","createdAt":"","actionRequired":true}],
        "workspaces":[{"id":"w","mainSessionId":ID,"projectId":"project","serverId":MACHINE,"handle":"w","name":"Archived","isArchived":true,"createdAt":""}]
    })).unwrap());
    assert!(available(MACHINE, &nav, ID).is_none());
    nav.sessions[0].workspace_id = Some("w".into());
    nav.workspaces[0].main_session_id = None;
    assert!(available(MACHINE, &nav, ID).is_none());
    nav.workspaces[0].is_archived = false;
    assert!(available(MACHINE, &nav, ID).is_some());
    assert!(available("other", &nav, ID).is_none());
    nav.sessions[0].is_archived = true;
    assert!(available(MACHINE, &nav, ID).is_none());
}

#[test]
fn notification_navigation_rejects_ambiguous_session_or_workspace_ownership() {
    let mut nav = navigation(&session());
    let mut duplicate = session();
    duplicate.id = ID.to_uppercase();
    nav.sessions.push(duplicate);
    assert!(available(MACHINE, &nav, ID).is_none());
    nav.sessions.pop();
    let ws = serde_json::from_value(json!({
        "id":"w", "mainSessionId":ID, "projectId":"project", "serverId":MACHINE,
        "handle":"w", "name":"Original", "isArchived":false, "createdAt":"now"
    }))
    .unwrap();
    nav.workspaces.push(ws);
    assert!(available(MACHINE, &nav, ID).is_some());
    let mut other = nav.workspaces[0].clone();
    other.id = "other".into();
    nav.workspaces.push(other);
    assert!(available(MACHINE, &nav, ID).is_none());
    nav.sessions[0].workspace_id = Some("w".into());
    assert!(available(MACHINE, &nav, ID).is_none());
    nav.workspaces[1].main_session_id = None;
    assert!(available(MACHINE, &nav, ID).is_some());
    nav.workspaces[1].id = "W".into();
    assert!(available(MACHINE, &nav, ID).is_none());
}
