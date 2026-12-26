use super::{bot_prompt, only, receipt, snapshot, start};
use crate::{
    BotState,
    action::{Receipt, SessionApi},
    outbox::{Notice, Outbox, QueueSnapshot, receipt::FollowUp},
};
use desktop_core::Client;
use serde_json::{Value, json};

fn chat(state: BotState) -> Outbox {
    let client = Client::new("https://example.invalid", None).unwrap();
    let mut chat = Outbox::new(SessionApi::new(client, "chat"));
    chat.bot = state;
    chat
}

fn ack(id: &str, delivered: &str) -> Value {
    json!({"sessionId":"CHAT", "queueItemId":id, "delivered":delivered, "accepted":true})
}

fn sent(id: &str) -> Result<Receipt, String> {
    Ok(serde_json::from_value(ack(id, "sent")).unwrap())
}

#[test]
fn a_live_prompt_acknowledges_only_its_own_send_before_or_after_http_completion() {
    for before in [true, false] {
        let mut entries = super::Deliveries::default();
        super::start(&mut entries, "mine");
        if before {
            entries.finish("mine", Ok(super::receipt("sent")));
        }
        assert!(!entries.confirm_chat(|id| (id == "peer").then_some(2)));
        assert!(entries.confirm_chat(|id| (id == "mine").then_some(2)));
        assert!(!entries.awaiting_echo("mine"));
        if !before {
            entries.finish("mine", Err("timeout".into()));
        }
        assert!(entries.is_empty());
    }
    let mut bot = super::Deliveries::default();
    bot.push(super::bot_prompt("bot"), vec![]);
    assert!(!bot.confirm_chat(|_| Some(1)));
    let mut runner = super::Deliveries::new(true);
    super::start(&mut runner, "runner");
    assert!(!runner.confirm_chat(|_| Some(1)));
}

#[test]
fn fresh_send_uses_the_feed_in_either_order_and_checks_only_the_unconfirmed_message() {
    for early in [true, false] {
        let mut chat = chat(BotState::Ordinary);
        let outgoing = start(&mut chat.entries, "hello");
        let mode = chat.live_mode(&outgoing);
        let echo = snapshot(json!([]), json!([{"role":"user","messageId":"Hello"}]));
        let other = snapshot(
            json!([]),
            json!([
                {"role":"user","messageId":"hello","attribution":{"plugin":"App"}},
                {"role":"user","messageId":"hello","sessionId":"other"}
            ]),
        );
        if early {
            chat.entries.reconcile(&echo, QueueSnapshot::Ordinary);
        }
        assert_eq!(
            chat.settle_receipt("hello", mode, sent("HELLO")),
            FollowUp::Live
        );
        chat.entries.reconcile(&other, QueueSnapshot::Visible);
        assert_eq!(chat.entries.awaiting_echo("hello"), !early);
        assert!(!chat.entries.awaiting_echo("other"));
        if !early {
            assert_eq!(only(&chat.entries).notice, Notice::Accepted);
            assert!(chat.entries.retry("hello").is_none());
        }
        chat.entries.reconcile(&echo, QueueSnapshot::Ordinary);
        assert!(!chat.entries.awaiting_echo("hello"));
        assert!(chat.entries.is_empty());
    }
}

#[test]
fn unclear_receipts_and_changed_chat_modes_keep_full_recovery() {
    let mut cases = vec![Err("offline".into()), Ok(receipt("sent"))];
    for (key, value) in [
        ("queueItemId", Value::Null),
        ("sessionId", Value::Null),
        ("queueItemId", json!("other")),
        ("sessionId", json!("other")),
        ("accepted", json!(false)),
        ("steerDeclined", json!(true)),
        ("delivered", json!("upcoming")),
        ("delivered", Value::Null),
    ] {
        let mut response = ack("one", "sent");
        response[key] = value;
        cases.push(Ok(serde_json::from_value(response).unwrap()));
    }
    for response in cases {
        let mut chat = chat(BotState::Ordinary);
        let prompt = start(&mut chat.entries, "one");
        let mode = chat.live_mode(&prompt);
        assert!(matches!(
            chat.settle_receipt("one", mode, response),
            FollowUp::Reload
        ));
    }
    let mut chat = chat(BotState::Active);
    chat.entries.push(bot_prompt("test"), vec![]);
    let prompt = chat.entries.ready().unwrap().start(vec![]);
    let mode = chat.live_mode(&prompt);
    chat.bot = BotState::Archived;
    assert_eq!(
        chat.settle_receipt("test", mode, sent("test")),
        FollowUp::Reload
    );
}

#[test]
fn before_a_steer_is_declined_the_same_queue_item_can_already_be_visible() {
    let mut chat = chat(BotState::Ordinary);
    let prompt = start(&mut chat.entries, "message");
    let mode = chat.live_mode(&prompt);
    let queued = snapshot(json!([{"id":"MESSAGE", "text":"same text"}]), json!([]));
    chat.entries.reconcile(&queued, QueueSnapshot::Ordinary);
    assert!(!chat.entries.awaiting_echo("message"));
    let mut result = ack("message", "queued");
    result["steerDeclined"] = json!(true);
    let ack = serde_json::from_value(result).unwrap();
    assert_eq!(
        chat.settle_receipt("message", mode, Ok(ack)),
        FollowUp::Queue
    );
    assert!(chat.entries.awaiting_echo("message"));
    let unrelated = snapshot(
        json!([{"id":"message", "text":"same text","attribution":{"plugin":"App"}}]),
        json!([]),
    );
    assert!(!chat.entries.settle_queued("message", &unrelated));
    assert!(!chat.entries.settle_queued("other", &queued));
    assert!(chat.entries.settle_queued("message", &queued));
    assert!(chat.entries.is_empty());
}

#[test]
fn an_acknowledged_steer_waits_for_a_visible_next_step_without_reloading_on_absorption() {
    let mut chat = chat(BotState::Ordinary);
    let prompt = start(&mut chat.entries, "note");
    let mode = chat.live_mode(&prompt);
    let response = serde_json::from_value(ack("note", "steered")).unwrap();
    assert_eq!(
        chat.settle_receipt("note", mode, Ok(response)),
        FollowUp::Queue
    );
    let transient = snapshot(json!([{"id":"note","text":"same text"}]), json!([]));
    assert!(!chat.entries.settle_queued("note", &transient));
    assert!(chat.entries.awaiting_echo("note"));
    let step = snapshot(
        json!([{"id":"NOTE","text":"same text","steered":true}]),
        json!([]),
    );
    chat.entries.reconcile(&step, QueueSnapshot::Visible);
    assert_eq!(only(&chat.entries).notice, Notice::WaitingOnTool);
    assert!(!chat.entries.awaiting_echo("note"));
    chat.entries
        .reconcile(&snapshot(json!([]), json!([])), QueueSnapshot::Visible);
    assert!(!chat.entries.awaiting_echo("note"));
    assert_eq!(only(&chat.entries).notice, Notice::Accepted);
}

#[test]
fn a_replayed_receipt_cannot_depend_on_a_second_live_event() {
    let mut chat = chat(BotState::Ordinary);
    let prompt = start(&mut chat.entries, "one");
    let mode = chat.live_mode(&prompt);
    assert_eq!(
        chat.settle_receipt("one", mode, Err("offline".into())),
        FollowUp::Reload
    );
    chat.entries.retry("one").unwrap();
    chat.entries
        .checked("one", None, Ok(&snapshot(json!([]), json!([]))));
    let retry = chat.entries.ready().unwrap().start(vec![]);
    let mode = chat.live_mode(&retry);
    assert_eq!(
        chat.settle_receipt("one", mode, sent("one")),
        FollowUp::Reload
    );
}

#[test]
fn concurrent_bot_receipts_keep_the_original_send_time_until_each_conversation_echo() {
    let mut chat = chat(BotState::Active);
    for id in ["a", "b"] {
        chat.entries.push(bot_prompt(id), vec![]);
    }
    let first = chat.entries.ready().unwrap().start(vec![]);
    let second = chat.entries.ready().unwrap().start(vec![]);
    let a = chat.live_mode(&first);
    let b = chat.live_mode(&second);
    let sent_at = chat
        .entries
        .messages()
        .next()
        .unwrap()
        .submitted_at
        .unwrap();
    assert!(chat.entries.confirm_bot(|id| id == "b"));
    assert_eq!(chat.settle_receipt("b", b, sent("b")), FollowUp::Live);
    assert_eq!(chat.settle_receipt("a", a, sent("a")), FollowUp::Live);
    assert!(!chat.entries.awaiting_echo("b"));
    assert!(chat.entries.awaiting_echo("a"));
    let row = only(&chat.entries);
    let at = row.attempted_at.unwrap();
    assert_eq!(row.bot_pending(at, false).unwrap().sent_at, Some(sent_at));
    assert!(chat.entries.confirm_bot(|id| id == "a"));
    assert!(!chat.entries.awaiting_echo("a"));
    chat.entries
        .insert(bot_prompt("old"), vec![], Some("interrupted".into()));
    assert!(
        only(&chat.entries)
            .bot_pending(at, false)
            .unwrap()
            .sent_at
            .is_none()
    );
}
