use super::*;
use crate::tests::{assistant, page, patch};
use desktop_core::Client;
use serde_json::json;

fn feed() -> (Api, Live, Session) {
    let client = Client::new("https://example.invalid", None).unwrap();
    let connection = client.connection_id();
    let mut session = Session {
        chat_connection: Some(connection),
        ..Session::default()
    };
    let mut item = assistant("turn", 1);
    item["sessionId"] = json!("chat");
    session.install(page(vec![item], 9, None));
    session.changed = false;
    (
        Api::new(client, "chat", false),
        Live::new(connection, 9),
        session,
    )
}

fn event(id: u64, kind: &str, payload: Value) -> Event {
    serde_json::from_value(json!({
        "previousEventId": id - 1, "id": id, "subjectRevision": id,
        "subjectId": "chat", "serverId": "mac", "createdAt": "2026-01-02T00:00:00Z",
        "kind": kind, "payload": payload
    }))
    .unwrap()
}

fn start() -> Event {
    event(
        10,
        "session.updated",
        json!({
            "turnState": "started", "initiatedBy":"user", "turnId": "task", "chatItemId":"turn", "serverId":"mac"
        }),
    )
}

fn usage(id: u64) -> Event {
    event(
        id,
        "session.updated",
        json!({"serverId":"mac", "sessionUpdate":"usage_update", "used":38,"inputTokens":24,"outputTokens":14}),
    )
}

#[test]
fn socket_checks_each_revision_independently_of_history() {
    let (_, mut live, _) = feed();
    assert!(live.advance(&usage(10)).unwrap());
    assert!(!live.advance(&usage(10)).unwrap());
    assert!(!live.advance(&event(10, "keepalive", json!({}))).unwrap());
    assert!(live.advance(&event(11, "keepalive", json!({}))).is_err());
    assert!(
        live.advance(&event(10, "snapshot_required", json!({})))
            .is_err()
    );
    assert!(live.advance(&usage(12)).is_err());
    let mut other = usage(11);
    other.envelope.insert("serverId".to_string(), json!("peer"));
    assert!(live.advance(&other).is_err());
    assert_eq!(live.received, 10);
}

#[test]
fn optimized_events_require_the_current_wire_shape() {
    let mut e = usage(10);
    assert!(e.usage_only() && e.ordered());
    e.envelope.insert("globalEventId".into(), json!(548));
    assert!(e.ordered());
    e.envelope.insert("subjectRevision".into(), json!(9));
    assert!(!e.ordered());
    e.payload["label"] = json!("Model changed");
    assert!(!e.usage_only());
    let mut incomplete = usage(10);
    incomplete.previous_event_id = None;
    assert!(!incomplete.ordered());
    let mut other = usage(10);
    other.payload["serverId"] = json!("peer");
    assert!(!other.usage_only());
    let mut queue = event(10, "session.queue.updated", json!({"queue":[]}));
    assert!(queue.visible_queue());
    queue.payload["partial"] = json!(true);
    assert!(!queue.visible_queue());
}

#[test]
fn only_a_matching_generating_tail_can_confirm_start() {
    let (_, _, mut session) = feed();
    for (key, value) in [
        ("turnId", ""),
        ("chatItemId", "old"),
        ("serverId", "other"),
        ("turnState", "ended"),
        ("modelFallback", "fallback"),
    ] {
        let mut e = start();
        e.payload[key] = json!(value);
        assert!(!e.confirm_start(&mut session.history));
    }
    let mut other = start();
    other.subject_id = "other".to_string();
    assert!(!other.confirm_start(&mut session.history));
    assert!(start().confirm_start(&mut session.history));
    let mut later = start();
    later
        .envelope
        .insert("createdAt".into(), json!("2026-01-02T00:00:01Z"));
    assert!(later.confirm_start(&mut session.history));
    assert_eq!(
        session.history.turns[0].item.started_at.as_deref(),
        Some("2026-01-02T00:00:00Z")
    );
    let mut finished = assistant("turn", 1);
    finished["sessionId"] = json!("chat");
    finished["isGenerating"] = json!(false);
    session.install(page(vec![finished], 10, None));
    assert!(!start().confirm_start(&mut session.history));
}

#[tokio::test]
async fn queue_remains_ordered_when_a_snapshot_runs_ahead_of_the_socket() {
    let (api, mut live, mut s) = feed();
    let (tx, rx) = async_channel::unbounded();
    Live::reconcile(&mut s, page(vec![assistant("turn", 1)], 12, None)).unwrap();
    assert_eq!((live.received, s.cursor), (9, 12));
    let queue = || {
        event(
            10,
            "session.queue.updated",
            json!({"queue":[{"id":"queued"}]}),
        )
    };
    live.apply(&mut s, &api, queue(), &tx).await.unwrap();
    live.apply(&mut s, &api, queue(), &tx).await.unwrap();
    let Update::Queue(update) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(update.items[0]["id"], "queued");
    assert_eq!(update.cursor, 10);
    assert_eq!(update.session_id, "chat");
    assert_eq!(update.server_id, "mac");
    assert_eq!(update.connection_id, api.client.connection_id());
    live.apply(
        &mut s,
        &api,
        event(11, "session.output", patch("m", 11, "old", 0, 3)),
        &tx,
    )
    .await
    .unwrap();
    live.apply(&mut s, &api, usage(12), &tx).await.unwrap();
    assert!(rx.is_empty());
    assert_eq!((live.received, s.cursor), (12, 12));
    live.apply(
        &mut s,
        &api,
        event(13, "session.output", patch("m", 13, "new", 0, 3)),
        &tx,
    )
    .await
    .unwrap();
    assert_eq!(s.history.turns[0].response().unwrap().1.text, "new");
    assert_eq!((live.received, s.cursor), (13, 13));
}

#[tokio::test]
async fn coalescing_tracks_latest_coverage_and_keeps_explicit_recovery() {
    let (api, mut live, mut s) = feed();
    let (tx, rx) = async_channel::unbounded();
    live.apply(&mut s, &api, start(), &tx).await.unwrap();
    live.apply(&mut s, &api, usage(11), &tx).await.unwrap();
    s.publish(&tx).await.unwrap();
    assert!(matches!(rx.try_recv(), Ok(Update::History(_))));
    let Update::Progress(progress) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(progress.cursor, 11);
    assert!(progress.refresh);
    assert!(!s.snapshot);
    live.apply(&mut s, &api, usage(12), &tx).await.unwrap();
    s.publish(&tx).await.unwrap();
    let Update::Progress(progress) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(progress.cursor, 12);
    assert!(!progress.refresh);
    live.apply(&mut s, &api, usage(13), &tx).await.unwrap();
    s.refresh = true;
    s.publish(&tx).await.unwrap();
    assert!(matches!(rx.try_recv(), Ok(Update::RefreshSession)));
    assert!(rx.is_empty());
}

#[test]
fn partial_or_stale_history_cannot_displace_a_live_turn() {
    let (_, _, mut s) = feed();
    s.snapshot = true;
    assert!(Live::reconcile(&mut s, page(vec![], 8, None)).is_err());
    let mut partial = page(vec![], 12, None);
    partial.has_newer = true;
    assert!(Live::reconcile(&mut s, partial).is_err());
    assert!(s.snapshot);
    assert_eq!(s.cursor, 9);
    assert_eq!(s.history.turns[0].item.id, "turn");
}

#[tokio::test]
async fn fallback_survives_a_newer_snapshot_and_the_adapter_configuration_event() {
    let (api, mut live, mut session) = feed();
    let (tx, rx) = async_channel::bounded(5);
    session.cursor = 11;
    let previous = || {
        event(
            10,
            "session.updated",
            json!({"modelFallback":{"originalModel":"one","fallbackModel":"two","category":null}}),
        )
    };
    live.apply(&mut session, &api, previous(), &tx)
        .await
        .unwrap();
    live.apply(&mut session, &api, previous(), &tx)
        .await
        .unwrap();
    live.apply(
        &mut session,
        &api,
        event(
            11,
            "session.updated",
            json!({"configId":"model","value":"two","configOptions":[]}),
        ),
        &tx,
    )
    .await
    .unwrap();
    let Update::ModelFallback(notice) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(
        (notice.session_id.as_str(), notice.server_id.as_str()),
        ("chat", "mac")
    );
    assert_eq!(notice.connection_id, api.client.connection_id());
    assert_eq!(
        (
            notice.cursor,
            notice.original.as_str(),
            notice.replacement.as_str()
        ),
        (10, "one", "two")
    );
    assert!(rx.is_empty());
}

#[test]
fn only_a_well_formed_model_pair_in_the_current_session_can_show_a_warning() {
    let (api, _, _) = feed();
    for pair in [
        json!(null),
        json!({"originalModel":"one"}),
        json!({"originalModel":" ","fallbackModel":"two"}),
        json!({"originalModel":"one","fallbackModel":"one"}),
        json!({"originalModel":"one","fallbackModel":"two\nthree"}),
    ] {
        assert!(
            event(10, "session.updated", json!({"modelFallback":pair}))
                .model_fallback(&api)
                .is_none()
        );
    }
    let data = json!({"modelFallback":{"originalModel":"one","fallbackModel":"two"}});
    assert!(
        event(10, "session.error", data.clone())
            .model_fallback(&api)
            .is_none()
    );
    let mut other = event(10, "session.updated", data);
    other.payload["serverId"] = json!("other");
    assert!(other.model_fallback(&api).is_none());
    other.payload["serverId"] = json!("mac");
    other.subject_id = "other".into();
    assert!(other.model_fallback(&api).is_none());
}
