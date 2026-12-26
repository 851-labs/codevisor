use super::{Deliveries, Delivery, QueueSnapshot, bot_prompt, prompt, receipt, snapshot};
use serde_json::json;

#[test]
fn an_explicit_follow_up_stays_queued_even_if_the_previous_send_fails() {
    let mut entries = Deliveries::default();
    let first = prompt("first");
    entries.submit(first, vec![], true);
    for sending in [false, true] {
        if sending {
            entries.ready().unwrap().start(vec![]);
        }
        assert_eq!(entries.draft_delivery(false, true, true), Delivery::Queue);
        assert_eq!(entries.draft_delivery(false, false, false), Delivery::Queue);
        assert_eq!(entries.draft_delivery(false, true, false), Delivery::Steer);
    }
    let mut follow = prompt("next");
    follow.delivery = entries.draft_delivery(false, true, true);
    entries.submit(follow, vec![], true);
    entries.finish("first", Err("offline".into()));
    assert_eq!(entries.turn_prompt(), None);
    assert_eq!(
        entries.ready().unwrap().start(vec![]).delivery,
        Delivery::Queue
    );
}

#[test]
fn a_local_turn_bridges_either_order_of_receipt_and_transcript_until_detail_catches_up() {
    for receipt_first in [false, true] {
        let mut entries = Deliveries::default();
        entries.submit(prompt("turn"), vec![], true);
        entries.ready().unwrap().start(vec![]);
        if receipt_first {
            entries.finish("turn", Ok(receipt("sent")));
        }
        assert_eq!(entries.turn_prompt(), Some(("turn", "same text")));
        assert!(entries.confirm_chat(|id| (id == "turn").then_some(13)));
        if !receipt_first {
            entries.finish("turn", Err("lost response".into()));
        }
        assert!(entries.is_empty());
        entries.reconcile(
            &snapshot(
                json!([]),
                json!([{"role":"user","sequence":11,"messageId":"prior"}]),
            ),
            QueueSnapshot::Ordinary,
        );
        assert_eq!(entries.turn_prompt(), Some(("turn", "same text")));
        assert_eq!(entries.draft_delivery(false, true, true), Delivery::Queue);
        entries.reconcile(
            &snapshot(
                json!([]),
                json!([{"role":"user","sequence":13,"messageId":"turn"}]),
            ),
            QueueSnapshot::Ordinary,
        );
        assert_eq!(entries.turn_prompt(), None);
        assert_eq!(entries.draft_delivery(false, false, false), Delivery::Steer);
    }
}

#[test]
fn receipts_from_other_senders_and_stale_retry_checks_cannot_claim_new_recall() {
    let mut entries = Deliveries::default();
    entries.submit(prompt("id"), vec![], true);
    entries.ready().unwrap().start(vec![]);
    entries.reconcile(
        &snapshot(
            json!([]),
            json!([{
                "role":"user","text":"same text","messageId":"id",
                "attribution":{"kind":"app","viewId":"view","plugin":"Plugin"}
            }]),
        ),
        QueueSnapshot::Ordinary,
    );
    assert_eq!(entries.turn_prompt(), Some(("id", "same text")));
    entries.finish("id", Err("offline".into()));
    assert_eq!(entries.turn_prompt(), None);
    assert_eq!(entries.draft_delivery(false, false, false), Delivery::Steer);
    entries.retry("id").unwrap();
    assert_eq!(entries.turn_prompt(), None);
    entries.checked("id", None, Ok(&snapshot(json!([]), json!([]))));
    assert_eq!(entries.turn_prompt(), None);
    assert_eq!(entries.draft_delivery(false, true, true), Delivery::Queue);
}

#[test]
fn only_the_idle_composer_prompt_is_recalled_before_the_server_echo() {
    for message in [bot_prompt("bot"), prompt("command")] {
        let mut entries = Deliveries::default();
        entries.submit(message, vec![], false);
        assert_eq!(entries.turn_prompt(), None);
    }
    for placement in ["queued", "steered"] {
        let mut entries = Deliveries::default();
        entries.submit(prompt("mine"), vec![], true);
        entries.ready().unwrap().start(vec![]);
        entries.submit(prompt("follow"), vec![], true);
        entries.finish("mine", Ok(receipt(placement)));
        assert_eq!(entries.turn_prompt(), None);
    }
}
