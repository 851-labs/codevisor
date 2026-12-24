use super::*;
use crate::{
    action::{Delivery, Prompt, SessionApi},
    outbox::{Notice, Persistence, queue::Earlier},
};
use desktop_core::Client;
use serde_json::json;
use uuid::Uuid;

fn detail(cursor: u64, queue: Value, messages: Value) -> Detail {
    serde_json::from_value(json!({
        "session":{"id":"chat","serverId":"machine"},
        "eventCursor":cursor, "promptQueue":queue, "items":messages
    }))
    .unwrap()
}

fn chat() -> (Outbox, Detail) {
    let client = Client::new("https://example.invalid", None).unwrap();
    let mut outbox = Outbox::new(SessionApi::new(client, "chat"));
    outbox.bot = BotState::Ordinary;
    outbox.persistence = Persistence::Bound {
        snapshot: serde_json::from_value(json!({
            "session":"chat", "machine":"machine", "messages":[]
        }))
        .unwrap(),
        save: Box::new(|_| {}),
    };
    let initial = detail(10, json!([]), json!([]));
    assert!(outbox.install(&initial));
    (outbox, initial)
}

fn event(outbox: &Outbox, cursor: u64, items: Value) -> QueueUpdate {
    QueueUpdate {
        connection_id: outbox.api.client.connection_id(),
        session_id: "chat".into(),
        server_id: "machine".into(),
        cursor,
        items,
    }
}

fn item(id: &str) -> Value {
    json!({"id":id, "sessionId":"chat", "text":"again"})
}

fn prompt(number: u128) -> Prompt {
    Prompt {
        message_id: format!("send-{number}"),
        client_action_id: Uuid::from_u128(number),
        text: "again".into(),
        attachments: Vec::new(),
        delivery: Delivery::Steer,
        plan: None,
    }
}

#[test]
fn covered_details_keep_processing_steers_and_reject_unseen_cursor_advances() {
    let (mut outbox, mut pane) = chat();
    let mut step = item("step");
    step["steered"] = json!(true);
    let update = event(&outbox, 11, json!([step, item("queued")]));
    assert_eq!(outbox.receive_queue(&mut pane, &update), Update::Applied);
    assert_eq!(pane.event_cursor, 10);
    assert!(outbox.reads.current(None, 10));
    assert_eq!(outbox.entries.waiting_on_tool("step"), Some("step"));
    assert_eq!(pane.queue().next().unwrap().id, "queued");

    for cursor in [12, 14] {
        let mut fresh = detail(cursor, json!([item("queued")]), json!([]));
        assert!(outbox.install(&fresh));
        assert!(!outbox.use_live_queue(&mut fresh, cursor - 1));
        assert!(outbox.use_live_queue(&mut fresh, cursor));
        assert_eq!(fresh.steers().next().unwrap().id, "step");
        assert_eq!(fresh.queue().count(), 1);
        assert_eq!(outbox.entries.messages().count(), 1);
    }
}

#[test]
fn live_coverage_requires_the_same_pending_rows_in_server_order() {
    let (mut outbox, mut pane) = chat();
    let update = event(&outbox, 11, json!([item("a"), item("b")]));
    assert_eq!(outbox.receive_queue(&mut pane, &update), Update::Applied);
    let mut edited = item("a");
    edited["text"] = json!("edited");
    let mut app = item("a");
    app["attribution"] = json!({"kind":"app","plugin":"Tools","viewId":"tools"});
    let mut upload = item("a");
    upload["attachments"] = json!([{
        "fileId":"file", "name":"text", "mimeType":"text/plain", "kind":"file", "sizeBytes":2
    }]);
    for queue in [
        json!([item("b"), item("a")]),
        json!([item("a")]),
        json!([item("a"), item("b"), item("other")]),
        json!([edited, item("b")]),
        json!([app, item("b")]),
        json!([upload, item("b")]),
    ] {
        let mut fresh = detail(12, queue, json!([]));
        assert!(outbox.install(&fresh));
        assert!(!outbox.use_live_queue(&mut fresh, 14));
    }
}

#[test]
fn a_newer_event_beats_a_slow_detail_a_pending_queue_read_and_another_panes_replay() {
    let (mut outbox, mut first) = chat();
    let mut second = detail(10, json!([]), json!([]));
    let read = outbox.begin_queue_read(&first);
    let old = event(&outbox, 11, json!([item("old")]));
    assert_eq!(outbox.receive_queue(&mut first, &old), Update::Applied);
    let old_revision = outbox.queue.revision;
    let current = event(&outbox, 14, json!([item("new")]));
    assert_eq!(outbox.receive_queue(&mut first, &current), Update::Applied);
    assert!(!outbox.finish_queue_read(read, Some(Vec::new())));
    assert!(!outbox.copy_queue(old_revision, &mut second));
    assert!(outbox.copy_queue(outbox.queue.revision, &mut second));
    assert_eq!(second.queue().next().unwrap().id, "new");
    let mut slow = detail(12, json!([item("old")]), json!([]));
    assert!(outbox.install(&slow));
    assert!(outbox.use_live_queue(&mut slow, 12));
    assert_eq!(slow.queue().next().unwrap().id, "new");
    for replay in [&old, &current] {
        assert_eq!(
            outbox.receive_queue(&mut second, replay),
            Update::AlreadyCurrent
        );
        assert_eq!(second.queue().next().unwrap().id, "new");
    }
    let removal = event(&outbox, 15, json!([]));
    assert_eq!(outbox.receive_queue(&mut second, &removal), Update::Applied);
    assert!(outbox.copy_queue(outbox.queue.revision, &mut slow));
    assert!(slow.prompt_queue.is_empty());
    assert!(outbox.reads.current(None, 12));
}

#[test]
fn full_reads_at_the_same_cursor_have_one_winner_and_do_not_grant_live_coverage() {
    let (mut outbox, mut pane) = chat();
    let old = outbox.begin_queue_read(&pane);
    let fresh = outbox.begin_queue_read(&pane);
    let items = serde_json::from_value(json!([item("edited")])).unwrap();
    assert!(outbox.finish_queue_read(fresh, Some(items)));
    assert!(!outbox.finish_queue_read(old, Some(Vec::new())));
    assert!(outbox.copy_queue(outbox.queue.revision, &mut pane));
    assert_eq!(pane.queue().next().unwrap().id, "edited");
    let mut later = detail(12, json!([item("edited")]), json!([]));
    assert!(outbox.install(&later));
    assert!(!outbox.use_live_queue(&mut later, 12));
}

#[test]
fn invalid_rows_never_acknowledge_a_send_or_authorize_an_empty_queue() {
    for rows in [
        Value::Null,
        json!([item("send-1"), {"id":"foreign","sessionId":"other","text":"ignored"}]),
        json!([{"id":"send-1","text":"missing session"}]),
        json!([{"id":"send-1","sessionId":"chat"}]),
        json!([item("send-1"), item("SEND-1")]),
        json!([{"id":"send-1","sessionId":"chat","text":"message","origin":"unknown"}]),
        json!([{"id":"send-1","sessionId":"chat","text":"message","attribution":null}]),
    ] {
        let (mut outbox, mut pane) = chat();
        let initial = event(&outbox, 11, json!([]));
        assert_eq!(outbox.receive_queue(&mut pane, &initial), Update::Applied);
        outbox.entries.push(prompt(1), vec![]);
        outbox.entries.ready().unwrap().start(vec![]);
        let bad = event(&outbox, 12, rows);
        assert_eq!(outbox.receive_queue(&mut pane, &bad), Update::Refresh);
        assert!(pane.prompt_queue.is_empty());
        assert_eq!(outbox.entries.undelivered().count(), 1);
        let mut fresh = detail(13, json!([]), json!([]));
        assert!(outbox.install(&fresh));
        assert!(!outbox.use_live_queue(&mut fresh, 13));
    }
}

#[test]
fn an_update_requires_the_original_ordinary_chat_and_live_outbox() {
    let (mut outbox, mut pane) = chat();
    let (other, _) = chat();
    let correct = event(&outbox, 11, json!([item("foreign")]));
    let mut wrong_session = event(&outbox, 11, correct.items.clone());
    wrong_session.session_id = "elsewhere".into();
    let mut wrong_server = event(&outbox, 11, correct.items.clone());
    wrong_server.server_id = "other".into();
    for update in [
        wrong_session,
        wrong_server,
        event(&other, 11, correct.items.clone()),
    ] {
        assert_eq!(outbox.receive_queue(&mut pane, &update), Update::Refresh);
    }
    pane.runner = true;
    assert_eq!(outbox.receive_queue(&mut pane, &correct), Update::Refresh);
    pane.runner = false;
    outbox.bot = BotState::Active;
    assert_eq!(outbox.receive_queue(&mut pane, &correct), Update::Refresh);
    outbox.invalidate();
    outbox.bot = BotState::Ordinary;
    assert_eq!(outbox.receive_queue(&mut pane, &correct), Update::Refresh);
    assert!(pane.prompt_queue.is_empty());
}

#[test]
fn a_steer_releases_only_its_own_send_and_survives_absorption_until_its_echo() {
    let (mut outbox, mut pane) = chat();
    outbox.entries.push(prompt(1), vec![]);
    outbox.entries.push(prompt(2), vec![]);
    outbox.entries.ready().unwrap().start(vec![]);
    let mut app = item("send-1");
    app["attribution"] = json!({"kind":"app","viewId":"one","plugin":"Tools"});
    let attributed = event(&outbox, 11, json!([app]));
    assert_eq!(
        outbox.receive_queue(&mut pane, &attributed),
        Update::Applied
    );
    assert!(outbox.entries.ready().is_none());
    assert_eq!(outbox.entries.undelivered().count(), 2);
    let mut step = item("SEND-1");
    step["steered"] = json!(true);
    let waiting = event(&outbox, 12, json!([step]));
    assert_eq!(outbox.receive_queue(&mut pane, &waiting), Update::Applied);
    assert_eq!(outbox.entries.waiting_on_tool("send-1"), Some("SEND-1"));
    let next = outbox.entries.ready().unwrap().start(vec![]);
    assert_eq!(next.message_id, "send-2");
    let empty = event(&outbox, 13, json!([]));
    assert_eq!(outbox.receive_queue(&mut pane, &empty), Update::Applied);
    assert_eq!(
        outbox.entries.messages().next().unwrap().notice,
        Notice::Accepted
    );
    let mut echoed = detail(14, json!([]), json!([{"role":"user","messageId":"send-1"}]));
    assert!(outbox.install(&echoed));
    assert!(outbox.use_live_queue(&mut echoed, 14));
    let mut messages = outbox.entries.messages();
    let remaining = messages.next().unwrap();
    assert_eq!(remaining.id, "send-2");
    assert!(matches!(remaining.notice, Notice::Sending(_)));
    assert!(messages.next().is_none());
}

#[test]
fn a_covered_empty_queue_still_needs_missing_transcript_pages() {
    let (mut outbox, mut pane) = chat();
    outbox.next_sequence = 5;
    outbox
        .entries
        .insert(prompt(1), vec![], Some("lost receipt".into()));
    let empty = event(&outbox, 11, json!([]));
    assert_eq!(outbox.receive_queue(&mut pane, &empty), Update::Applied);
    let mut tail = serde_json::from_value(json!({
        "session":{"id":"chat","serverId":"machine"},"eventCursor":13,
        "nextBefore":"12","promptQueue":[],"items":[{"role":"assistant","sequence":12}]
    }))
    .unwrap();
    assert!(outbox.install(&tail));
    assert!(outbox.use_live_queue(&mut tail, 13));
    assert!(outbox.earlier_read(&tail).is_some());
    assert_eq!(outbox.next_sequence, 5);
    let update = event(&outbox, 14, json!([item("other")]));
    assert_eq!(outbox.receive_queue(&mut tail, &update), Update::Applied);
    assert_eq!(outbox.next_sequence, 5);
    assert_eq!(outbox.entries.undelivered().count(), 1);
}

#[test]
fn a_late_echo_scan_cannot_restore_a_withdrawn_steer_from_the_panes_old_queue() {
    let (mut outbox, mut pane) = chat();
    let mut step = item("step");
    step["steered"] = json!(true);
    let update = event(&outbox, 11, json!([step]));
    assert_eq!(outbox.receive_queue(&mut pane, &update), Update::Applied);
    let earlier = Earlier {
        cursor: pane.event_cursor,
        read: pane.read,
        echoes: Default::default(),
    };
    outbox.invalidate_queue();
    outbox.entries.withdraw("step");
    assert!(outbox.entries.is_empty());
    assert_eq!(pane.steers().next().unwrap().id, "step");
    assert!(outbox.apply_earlier(&mut pane, &earlier));
    assert!(outbox.entries.is_empty());
}
