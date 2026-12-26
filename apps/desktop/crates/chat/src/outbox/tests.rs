mod failures;
mod receipts;
mod turns;

use super::{Deliveries, Message, Notice, QueueSnapshot};
use crate::{
    action::{Delivery, Prompt, Receipt},
    session::{Attachment, Detail, Runner},
};
use serde_json::{Value, json};

fn snapshot(queue: Value, items: Value) -> Detail {
    serde_json::from_value(json!({
        "eventCursor": 10, "session": {"id":"chat"}, "promptQueue":queue, "items":items
    }))
    .unwrap()
}

fn attachment() -> Attachment {
    Attachment {
        file_id: "file".into(),
        name: "photo.png".into(),
        mime_type: "image/png".into(),
        size_bytes: 123,
        kind: "image".into(),
    }
}

fn prompt(id: &str) -> Prompt {
    let mut prompt = Prompt::new("same text".into(), Vec::new(), Delivery::Steer);
    prompt.message_id = id.into();
    prompt
}

fn start(entries: &mut Deliveries, id: &str) -> Prompt {
    entries.push(prompt(id), Vec::new());
    entries.ready().unwrap().start(vec![attachment()])
}

fn receipt(delivered: &str) -> Receipt {
    serde_json::from_value(json!({"accepted":true,"delivered":delivered})).unwrap()
}

fn only(entries: &Deliveries) -> Message<'_> {
    let mut rows = entries.messages();
    let row = rows.next().unwrap();
    assert!(rows.next().is_none());
    row
}

fn bot_prompt(id: &str) -> Prompt {
    let mut message = prompt(id);
    message.delivery = Delivery::Bot {
        after_sequence: Some(42),
    };
    message
}

#[test]
fn bot_bubbles_keep_their_anchor_and_upload_until_confirmed_by_the_conversation() {
    use desktop_transcript::BotDelivery;
    use std::time::Duration;
    let mut entries = Deliveries::default();
    entries.push(bot_prompt("first"), vec![]);
    let start = only(&entries).attempted_at.unwrap();
    let pending = |entries: &Deliveries, ms| {
        only(entries)
            .bot_pending(start + Duration::from_millis(ms), false)
            .unwrap()
    };
    assert_eq!(pending(&entries, 999).delivery, None);
    assert_eq!(pending(&entries, 1000).delivery, Some(BotDelivery::Sending));
    entries.ready().unwrap().start(vec![attachment()]);
    let response = serde_json::from_value(json!({
        "accepted":true,"delivered":"queued","steerDeclined":true
    }))
    .unwrap();
    entries.finish("first", Ok(response));
    let accepted = pending(&entries, 1200);
    assert_eq!(accepted.after_sequence, Some(42));
    assert_eq!(accepted.attachments[0].file_id, "file");
    assert_eq!(accepted.delivery, None);
    assert!(!entries.needs_retention());
    assert!(entries.retry("first").is_none());
    assert!(!entries.confirm_bot(|id| id == "other"));
    assert!(entries.confirm_bot(|id| id == "first"));
    assert!(entries.is_empty());
}

#[test]
fn bot_sends_can_finish_out_of_order_while_agent_sends_stay_serial() {
    let mut entries = Deliveries::default();
    entries.push(bot_prompt("first"), vec![]);
    entries.push(bot_prompt("second"), vec![]);
    assert_eq!(entries.ready().unwrap().start(vec![]).message_id, "first");
    assert_eq!(entries.ready().unwrap().start(vec![]).message_id, "second");
    assert!(entries.ready().is_none());
    entries.finish("second", Ok(receipt("sent")));
    entries.finish("first", Err("offline".into()));
    assert_eq!(
        entries
            .messages()
            .map(|item| (item.id, item.notice))
            .collect::<Vec<_>>(),
        [
            ("first", Notice::Failed("offline")),
            ("second", Notice::Accepted)
        ]
    );
    let mut agent = Deliveries::default();
    start(&mut agent, "first");
    agent.push(prompt("second"), vec![]);
    assert!(agent.ready().is_none());
    agent.finish("first", Ok(receipt("sent")));
    assert_eq!(agent.ready().unwrap().start(vec![]).message_id, "second");
}

#[test]
fn a_bot_echo_before_the_receipt_settles_only_its_own_send() {
    let mut entries = Deliveries::default();
    entries.push(bot_prompt("first"), vec![]);
    entries.push(bot_prompt("next"), vec![]);
    entries.ready().unwrap().start(vec![]);
    assert!(entries.confirm_bot(|id| id == "first"));
    assert_eq!(entries.ready().unwrap().start(vec![]).message_id, "next");
    entries.finish("first", Err("late error".into()));
    assert!(matches!(only(&entries).notice, Notice::Sending(_)));
    entries.finish("next", Err("lost receipt".into()));
    assert!(entries.confirm_bot(|id| id == "next"));
    assert!(entries.retry("next").is_none());
}

#[test]
fn archive_interrupts_waiting_bot_uploads_without_resending_them_on_restore() {
    let mut entries = Deliveries::default();
    entries.push(bot_prompt("before"), vec![]);
    entries.archived();
    assert!(entries.ready().is_none());
    assert!(matches!(only(&entries).notice, Notice::Failed(_)));
    assert!(entries.needs_retention());
    entries.push(bot_prompt("after"), vec![]);
    assert_eq!(entries.ready().unwrap().start(vec![]).message_id, "after");
    entries.finish("after", Ok(receipt("sent")));
    entries.confirm_bot(|id| id == "after");
    entries.discard("before");
    assert!(entries.is_empty());
}

#[test]
fn accepted_steer_keeps_its_contents_until_echo_even_after_the_queue_empties() {
    let mut entries = Deliveries::default();
    let sent = start(&mut entries, "one");
    entries.finish("one", Ok(receipt("steered")));
    entries.push(sent, Vec::new());
    let empty = snapshot(json!([]), json!([]));
    entries.reconcile(&empty, QueueSnapshot::Ordinary);
    assert_eq!(only(&entries).notice, Notice::Accepted);
    assert!(entries.ready().is_none());
    assert!(entries.retry("one").is_none());

    let queue = json!([{"id":"ONE","steered":true,"text":"server summary"}]);
    let waiting = snapshot(queue.clone(), json!([]));
    assert!(waiting.queue().next().is_none());
    entries.reconcile(&waiting, QueueSnapshot::Visible);
    entries.reconcile(&waiting, QueueSnapshot::Visible);
    entries.reconcile(&empty, QueueSnapshot::Ordinary);
    let bubble = only(&entries);
    assert_eq!(bubble.id, "ONE");
    assert_eq!(bubble.text, "same text");
    assert_eq!(bubble.attachments, &[attachment()]);
    assert_eq!(bubble.notice, Notice::WaitingOnTool);
    assert_eq!(entries.waiting_on_tool("one"), Some("ONE"));

    entries.reconcile(&empty, QueueSnapshot::Visible);
    assert_eq!(only(&entries).notice, Notice::Accepted);
    assert_eq!(only(&entries).attachments, &[attachment()]);
    assert_eq!(entries.waiting_on_tool("ONE"), None);
    let echo = snapshot(queue, json!([{"role":"user","messageId":"one"}]));
    entries.reconcile(&echo, QueueSnapshot::Visible);
    assert!(entries.is_empty());
    assert!(entries.ready().is_none());
}

#[test]
fn server_confirmation_before_the_response_cannot_finish_the_next_send() {
    let mut entries = Deliveries::default();
    start(&mut entries, "a");
    entries.push(prompt("b"), Vec::new());
    let waiting = snapshot(json!([{"id":"A","text":"first","steered":true}]), json!([]));
    entries.reconcile(&waiting, QueueSnapshot::Visible);
    assert_eq!(entries.ready().unwrap().start(Vec::new()).message_id, "b");
    entries.finish("a", Err("late error".into()));
    let states: Vec<_> = entries.messages().map(|row| (row.id, row.notice)).collect();
    assert!(matches!(
        states.as_slice(),
        [("A", Notice::WaitingOnTool), ("b", Notice::Sending(_))]
    ));
    assert_eq!(
        entries.messages().next().unwrap().attachments,
        &[attachment()]
    );

    let echo = snapshot(
        json!([]),
        json!([{"role":"user","messageId":"B","text":"same text"}]),
    );
    entries.reconcile(&echo, QueueSnapshot::Ordinary);
    entries.finish("b", Ok(receipt("sent")));
    assert_eq!(only(&entries).id, "A");
    entries.withdraw("A");
    assert!(entries.is_empty());
}

#[test]
fn accepted_prompts_do_not_block_later_sends_or_settle_on_lookalikes() {
    let mut entries = Deliveries::default();
    start(&mut entries, "first");
    entries.finish("first", Ok(receipt("sent")));
    start(&mut entries, "second");
    entries.finish("second", Ok(receipt("sent")));
    let detail = snapshot(
        json!([]),
        json!([
            {"role":"user","messageId":"second","text":"same text"},
            {"role":"user","messageId":"first","sessionId":"other"},
            {"role":"user","messageId":"first","origin":"event"},
            {"role":"user","messageId":"first","origin":"fork"},
            {"role":"assistant","messageId":"first"},
            {"role":"user","messageId":"first","attribution":{"plugin":"App"}}
        ]),
    );
    entries.reconcile(&detail, QueueSnapshot::Visible);
    let row = only(&entries);
    assert_eq!((row.id, row.notice), ("first", Notice::Accepted));
    assert!(entries.ready().is_none());
}

#[test]
fn reconnect_restores_visible_steers_in_order_and_withdrawal_survives_absorption() {
    let mut entries = Deliveries::default();
    let waiting = snapshot(
        json!([
            {"id":"later","text":"later","steered":true,"createdAt":"2026-01-02","attachments":[attachment()]},
            {"id":"app","text":"earlier","steered":true,"createdAt":"2026-01-01","attribution":{"plugin":"Tools"}},
            {"id":"other","text":"foreign","steered":true,"sessionId":"other"},
            {"id":"system","text":"hidden","steered":true,"origin":"system"},
            {"id":"queued","text":"ordinary"}
        ]),
        json!([]),
    );
    entries.reconcile(&waiting, QueueSnapshot::Visible);
    assert_eq!(
        waiting.queue().map(|q| q.id.as_str()).collect::<Vec<_>>(),
        ["queued"]
    );
    let mut rows = entries.messages();
    assert_eq!(rows.next().unwrap().sender, Some("Tools"));
    assert_eq!(rows.next().unwrap().attachments, &[attachment()]);
    assert!(rows.next().is_none());
    drop(rows);
    let absorbed = snapshot(json!([]), json!([{"role":"user","messageId":"app"}]));
    entries.reconcile(&absorbed, QueueSnapshot::Visible);
    entries.withdraw("later");
    entries.reconcile(&absorbed, QueueSnapshot::Visible);
    assert_eq!(only(&entries).id, "app");
    let settled = snapshot(
        json!([]),
        json!([{"role":"user","messageId":"app","attribution":{"plugin":"Tools"}}]),
    );
    entries.reconcile(&settled, QueueSnapshot::Ordinary);
    assert!(entries.is_empty());
}

#[test]
fn immediate_send_keeps_one_bubble_across_the_transient_ordinary_queue() {
    let queue = snapshot(json!([{"id":"ID","text":"same text"}]), json!([]));
    let item = queue.queue().next().unwrap();
    for receipt_first in [true, false] {
        let mut entries = Deliveries::default();
        start(&mut entries, "id");
        if receipt_first {
            entries.finish("id", Ok(receipt("sent")));
        }
        entries.reconcile(&queue, QueueSnapshot::Ordinary);
        assert!(entries.shows_in_transcript(item));
        if !receipt_first {
            entries.finish("id", Ok(receipt("sent")));
        }
        entries.reconcile(&queue, QueueSnapshot::Visible);
        assert!(entries.shows_in_transcript(item));
        entries.reconcile(&snapshot(json!([]), json!([])), QueueSnapshot::Visible);
        assert_eq!(only(&entries).attachments, &[attachment()]);
        assert!(entries.ready().is_none());
        let settled = snapshot(json!([]), json!([{"role":"user","messageId":"id"}]));
        entries.reconcile(&settled, QueueSnapshot::Ordinary);
        assert!(entries.is_empty());
    }
}

#[test]
fn a_released_steer_returns_to_the_editable_queue_once() {
    let ordinary = snapshot(
        json!([{"id":"id","text":"same text","attachments":[attachment()]}]),
        json!([]),
    );
    for observed_steer in [false, true] {
        let mut entries = Deliveries::default();
        start(&mut entries, "id");
        entries.finish("id", Ok(receipt("steered")));
        if observed_steer {
            let waiting = snapshot(
                json!([{"id":"id","text":"same text","steered":true}]),
                json!([]),
            );
            entries.reconcile(&waiting, QueueSnapshot::Visible);
        }
        entries.reconcile(&ordinary, QueueSnapshot::Visible);
        assert!(entries.is_empty());
        assert_eq!(ordinary.queue().count(), 1);
        assert!(!entries.shows_in_transcript(ordinary.queue().next().unwrap()));
    }
}

#[test]
fn queued_fallback_has_one_row_and_the_authoritative_queue_takes_over() {
    let mut entries = Deliveries::default();
    start(&mut entries, "queued");
    let declined = serde_json::from_value(json!({"accepted":true, "steerDeclined":true})).unwrap();
    entries.finish("queued", Ok(declined));
    assert_eq!(only(&entries).delivery, Delivery::Queue);
    let queue = snapshot(
        json!([{"id":"QUEUED","text":"same text","attachments":[attachment()]}]),
        json!([]),
    );
    entries.reconcile(&queue, QueueSnapshot::Ordinary);
    assert!(entries.is_empty());
    assert_eq!(queue.queue().count(), 1);
}

fn runner_prompt() -> Prompt {
    Prompt {
        plan: None,
        message_id: "id".into(),
        client_action_id: uuid::Uuid::from_u128(15),
        text: "same text".into(),
        attachments: Vec::new(),
        delivery: Delivery::Steer,
    }
}

#[test]
fn a_runner_queue_wins_over_a_misleading_or_late_sent_receipt() {
    let mut queued = snapshot(
        json!([{"id":"id","sessionId":"chat","text":"server edit"}]),
        json!([]),
    );
    queued.runner = true;
    for receipt_first in [true, false] {
        let mut entries = Deliveries::new(true);
        entries.push(runner_prompt(), vec![]);
        entries.ready().unwrap().start(vec![]);
        if receipt_first {
            entries.finish("id", Ok(receipt("sent")));
        }
        entries.reconcile(&queued, QueueSnapshot::Ordinary);
        if !receipt_first {
            entries.finish("id", Ok(receipt("sent")));
        }
        assert!(entries.is_empty());
        assert!(!entries.shows_in_transcript(queued.queue().next().unwrap()));
        assert!(entries.retry("id").is_none());
    }
}

#[test]
fn a_withdrawn_runner_message_does_not_leave_a_permanent_local_queue_row() {
    let mut empty = snapshot(json!([]), json!([]));
    empty.runner = true;
    let mut entries = Deliveries::new(true);
    entries.push(runner_prompt(), vec![]);
    entries.ready().unwrap().start(vec![]);
    entries.finish("id", Ok(receipt("queued")));
    assert_eq!(only(&entries).delivery, Delivery::Queue);
    entries.reconcile(&empty, QueueSnapshot::Ordinary);
    assert!(entries.is_empty());
}

#[test]
fn runner_retries_preserve_wire_ids_and_stop_when_either_snapshot_confirms_the_send() {
    let mut empty = snapshot(json!([]), json!([]));
    empty.runner = true;
    for mut confirmed in [
        snapshot(
            json!([{"id":"id","sessionId":"chat","text":"edited"}]),
            json!([]),
        ),
        snapshot(json!([]), json!([{"messageId":"id","role":"user"}])),
    ] {
        confirmed.runner = true;
        let mut entries = Deliveries::new(true);
        entries.push(runner_prompt(), vec![]);
        let send = |entries: &mut Deliveries| {
            let request = entries.ready().unwrap().start(vec![]);
            serde_json::to_value(Runner::prompt(&request).unwrap()).unwrap()
        };
        let original = send(&mut entries);
        assert_eq!(
            original,
            json!({
                "messageId":"id", "clientActionId":"00000000-0000-0000-0000-00000000000f",
                "text":"same text", "delivery":"queue"
            })
        );
        entries.finish("id", Err("offline".into()));
        entries.retry("id").unwrap();
        entries.checked("id", Some(10), Ok(&empty));
        assert_eq!(send(&mut entries), original);
        entries.finish("id", Err("lost receipt".into()));
        entries.retry("id").unwrap();
        entries.checked("id", Some(10), Ok(&confirmed));
        assert!(entries.is_empty());
        assert!(entries.ready().is_none());
    }
}

#[test]
fn an_attachment_only_steer_supersedes_a_retry_lookup_in_flight() {
    let mut entries = Deliveries::default();
    let mut file_only = prompt("upload");
    file_only.text.clear();
    entries.push(file_only, Vec::new());
    entries.ready().unwrap().start(vec![attachment()]);
    entries.finish("upload", Err("lost receipt".into()));
    entries.retry("upload").unwrap();
    let waiting = snapshot(json!([{"id":"upload","text":"","steered":true}]), json!([]));
    entries.reconcile(&waiting, QueueSnapshot::Visible);
    entries.checked("upload", Some(10), Ok(&snapshot(json!([]), json!([]))));
    let bubble = only(&entries);
    assert!(bubble.text.is_empty());
    assert_eq!(bubble.file_count, 1);
    assert_eq!(bubble.attachments, &[attachment()]);
    assert_eq!(bubble.notice, Notice::WaitingOnTool);
    assert!(entries.ready().is_none());
}

#[test]
fn retry_reconciles_a_lost_receipt_before_allowing_another_request() {
    for detail in [
        snapshot(json!([]), json!([{"role":"user","messageId":"id"}])),
        snapshot(json!([{"id":"id","text":"queued"}]), json!([])),
        snapshot(
            json!([{"id":"id","text":"steered","steered":true}]),
            json!([]),
        ),
    ] {
        let mut entries = Deliveries::default();
        start(&mut entries, "id");
        entries.finish("id", Err("disconnected".into()));
        assert!(entries.retry("id").is_some());
        assert!(entries.retry("id").is_none());
        assert!(entries.ready().is_none());
        entries.checked("id", Some(10), Ok(&detail));
        assert!(entries.ready().is_none());
        assert!(entries.retry("id").is_none());
        entries.reconcile(&detail, QueueSnapshot::Visible);
        if detail.steers().next().is_some() {
            assert_eq!(only(&entries).notice, Notice::WaitingOnTool);
            assert_eq!(only(&entries).attachments, &[attachment()]);
        } else {
            assert!(entries.is_empty());
        }
    }
}

#[test]
fn retry_needs_a_successful_lookup_and_reuses_the_original_action_and_upload() {
    let mut entries = Deliveries::default();
    let sent = start(&mut entries, "id");
    entries.finish("id", Err("disconnected".into()));
    entries.retry("id").unwrap();
    entries.checked("id", Some(10), Err("offline".into()));
    assert_eq!(only(&entries).notice, Notice::Failed("offline"));
    assert!(entries.ready().is_none());
    entries.retry("id").unwrap();
    entries.checked("id", Some(11), Ok(&snapshot(json!([]), json!([]))));
    assert!(matches!(only(&entries).notice, Notice::Failed(_)));
    assert!(entries.ready().is_none());
    entries.retry("id").unwrap();
    entries.checked("id", Some(10), Ok(&snapshot(json!([]), json!([]))));
    let retried = entries.ready().unwrap().start(Vec::new());
    assert_eq!(
        serde_json::to_value(sent).unwrap(),
        serde_json::to_value(retried).unwrap()
    );
    entries.discard("id");
    assert!(matches!(only(&entries).notice, Notice::Sending(_)));
    entries.finish("id", Err("failed".into()));
    entries.discard("id");
    assert!(entries.is_empty());
}

#[test]
fn cancelled_update_waits_cannot_touch_in_flight_or_failed_requests() {
    let mut entries = Deliveries::default();
    let sent = start(&mut entries, "sending");
    entries.push(prompt("cancel"), vec![]);
    let queued = prompt("next");
    entries.push(queued.clone(), vec![]);
    entries.cancel_waiting("cancel");
    entries.cancel_waiting(&sent.message_id);
    assert_eq!(
        entries.messages().map(|item| item.id).collect::<Vec<_>>(),
        ["sending", "next"]
    );
    assert!(entries.ready().is_none());
    entries.finish(&sent.message_id, Err("offline".into()));
    entries.cancel_waiting(&sent.message_id);
    assert!(matches!(
        entries.messages().next().unwrap().notice,
        Notice::Failed(_)
    ));
    assert_eq!(
        entries.ready().unwrap().start(vec![]).client_action_id,
        queued.client_action_id
    );
    entries.cancel_waiting("next");
    assert_eq!(entries.messages().count(), 2);
}

#[test]
fn bot_update_waits_are_cancellable_until_the_request_starts() {
    use desktop_transcript::BotDelivery;
    let mut entries = Deliveries::default();
    entries.push(bot_prompt("wait"), vec![]);
    let now = only(&entries).attempted_at.unwrap();
    assert_eq!(
        only(&entries).bot_pending(now, true).unwrap().delivery,
        Some(BotDelivery::WaitingForUpdate)
    );
    entries.ready().unwrap().start(vec![]);
    assert_ne!(
        only(&entries).bot_pending(now, true).unwrap().delivery,
        Some(BotDelivery::WaitingForUpdate)
    );
    entries.cancel_waiting("wait");
    assert_eq!(only(&entries).id, "wait");
}

#[test]
fn recall_excludes_failed_openings_even_while_later_sends_advance() {
    let mut entries = Deliveries::default();
    entries.submit(prompt("first"), vec![], true);
    let first = entries.ready().unwrap().start(vec![]);
    entries.submit(prompt("next"), Vec::new(), true);
    assert_eq!(entries.turn_prompt(), Some(("first", first.text.as_str())));
    entries.finish("first", Err("offline".into()));
    assert_eq!(entries.turn_prompt(), None);
}

#[test]
fn recall_ignores_queued_messages_and_bot_sends() {
    let mut entries = Deliveries::default();
    let mut first = prompt("queued");
    first.delivery = Delivery::Queue;
    entries.submit(first, Vec::new(), true);
    entries.submit(bot_prompt("bot"), Vec::new(), true);
    assert_eq!(entries.turn_prompt(), None);
}
