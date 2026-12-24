use super::*;
use crate::{
    feed::runner::Replay,
    tests::{assistant, page, patch},
};
use desktop_core::Client;
use futures_util::stream::FuturesUnordered;
use serde_json::json;

fn chat() -> Session {
    let client = Client::new("https://example.invalid", None).unwrap();
    Session {
        cursor: 9,
        chat_connection: Some(client.connection_id()),
        ..Session::default()
    }
}

fn rename(id: u64) -> Value {
    json!({
        "id":id, "previousEventId":id-1, "subjectRevision":id, "globalEventId":100+id,
        "serverId":"machine", "subjectId":"chat", "createdAt":"2026-01-02T00:00:00Z",
        "kind":"session.updated", "payload":{
            "id":"chat", "serverId":"machine", "projectId":"project", "workspaceId":"workspace",
            "harnessId":"codex", "cwd":"/work", "title":"Renamed", "origin":"codevisor",
            "createdAt":"2026-01-01T00:00:00Z", "sidebarState":"idle",
            "sidebarStateChangedAt":"2026-01-01T00:00:00Z", "latestAttentionSequence":0,
            "lastSeenAttentionSequence":0, "unreadCount":0, "hasUnreadError":false,
            "actionRequired":false, "pendingPlanApproval":false, "usage":{}
        }
    })
}

fn event(frame: Value) -> Event {
    serde_json::from_value(frame).unwrap()
}

#[tokio::test]
async fn only_one_contiguous_summary_reaches_chat_and_replay_is_idempotent() {
    let (tx, rx) = async_channel::unbounded();
    let mut session = chat();
    session.apply(event(rename(10))).unwrap();
    session.apply(event(rename(10))).unwrap();
    session.publish(&tx).await.unwrap();
    let Update::SessionSummary(update) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(Some(update.connection_id), session.chat_connection);
    assert_eq!(update.cursor, 10);
    assert_eq!(update.summary, rename(10)["payload"]);
    assert_eq!(session.cursor, 10);
    session.apply(event(rename(10))).unwrap();
    session.publish(&tx).await.unwrap();
    assert!(rx.is_empty());
    assert!(session.apply(event(rename(12))).is_err());
    assert_eq!(session.cursor, 10);
}

#[test]
fn partial_runtime_unknown_or_mismatched_envelopes_request_a_full_read() {
    for (key, value) in [
        ("previousEventId", json!(null)),
        ("subjectRevision", json!(11)),
        ("globalEventId", json!(null)),
        ("createdAt", json!("")),
        ("subjectId", json!("other")),
        ("serverId", json!("other")),
        ("machineId", json!("other")),
        ("kind", json!("session.queue.updated")),
        ("payload", json!({"title":"Renamed"})),
        (
            "payload",
            json!({"sessionUpdate":"session_info_update","title":"Renamed"}),
        ),
    ] {
        let mut session = chat();
        let mut frame = rename(10);
        frame[key] = value;
        session.apply(event(frame)).unwrap();
        assert!(
            matches!(session.take_refresh(), Some(Update::RefreshSession)),
            "{key}"
        );
        assert_eq!(session.cursor, 10);
    }
}

#[tokio::test]
async fn a_summary_never_replaces_a_coalesced_refresh_or_streaming_history() {
    let (tx, rx) = async_channel::unbounded();
    for first in [true, false] {
        for kind in [
            "session.queue.updated",
            "session.updated",
            "session.updateGate.updated",
        ] {
            let mut session = chat();
            let mut frames = [rename(10), rename(11)];
            let other = &mut frames[usize::from(first)];
            other["kind"] = kind.into();
            if kind == "session.updated" {
                other["payload"]["sessionUpdate"] = "usage_update".into();
            }
            for frame in frames {
                session.apply(event(frame)).unwrap();
            }
            session.publish(&tx).await.unwrap();
            assert!(matches!(rx.try_recv(), Ok(Update::RefreshSession)));
            assert!(rx.is_empty());
        }
    }
    let mut session = chat();
    session.install(page(vec![assistant("turn", 0)], 9, None));
    session.changed = false;
    session.apply(event(rename(10))).unwrap();
    let mut stream = rename(11);
    stream["kind"] = "session.output".into();
    stream["payload"] = patch("m", 11, "Hi", 0, 2);
    session.apply(event(stream)).unwrap();
    session.publish(&tx).await.unwrap();
    let Update::History(history) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(history.turns[0].response().unwrap().1.text, "Hi");
    assert!(matches!(rx.try_recv(), Ok(Update::RefreshSession)));
    assert!(rx.is_empty());
}

#[test]
fn snapshots_reconnects_and_mixed_turn_updates_override_the_summary() {
    for kind in ["snapshot_required", "keepalive"] {
        let mut session = chat();
        session.apply(event(rename(10))).unwrap();
        session
            .apply(event(json!({"id":7,"kind":kind,"payload":{}})))
            .unwrap();
        assert!(session.snapshot);
        assert!(matches!(
            session.take_refresh(),
            Some(Update::RefreshSession)
        ));
    }
    let mut session = chat();
    session.refresh = true;
    session.apply(event(rename(10))).unwrap();
    assert!(matches!(
        session.take_refresh(),
        Some(Update::RefreshSession)
    ));
    let mut mixed = rename(11);
    mixed["payload"]["turnState"] = "ended".into();
    session.apply(event(mixed)).unwrap();
    assert!(session.snapshot);
    assert!(matches!(
        session.take_refresh(),
        Some(Update::RefreshSession)
    ));
}

#[tokio::test]
async fn runner_replay_always_refreshes_even_for_a_server_shaped_rename() {
    let (tx, rx) = async_channel::unbounded();
    let mut session = Session::default();
    let mut jobs = FuturesUnordered::new();
    let mut replay = Replay::start(&mut session, page(vec![], 0, None), &mut jobs, &tx)
        .await
        .unwrap();
    session.publish(&tx).await.unwrap();
    assert!(matches!(rx.try_recv(), Ok(Update::History(_))));
    replay.apply(&mut session, event(rename(1))).unwrap();
    session.publish(&tx).await.unwrap();
    assert!(matches!(rx.try_recv(), Ok(Update::RefreshSession)));
    assert!(!replay.pending() && rx.is_empty());
    assert_eq!(session.cursor, 1);
}
