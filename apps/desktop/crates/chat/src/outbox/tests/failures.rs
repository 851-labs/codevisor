use super::{Deliveries, Delivery, Notice, Prompt, QueueSnapshot, attachment, receipt, snapshot};
use serde_json::json;
use uuid::Uuid;

fn message(number: u128, delivery: Delivery) -> Prompt {
    Prompt {
        plan: None,
        message_id: format!("local-{number}"),
        client_action_id: Uuid::from_u128(number),
        text: "same text".into(),
        attachments: Vec::new(),
        delivery,
    }
}

#[test]
fn a_failure_stays_in_place_while_waiting_and_new_sends_advance() {
    for (delivery, placement) in [(Delivery::Steer, "sent"), (Delivery::Queue, "queued")] {
        let mut entries = Deliveries::default();
        entries.push(message(1, delivery), vec![]);
        entries.push(message(2, delivery), vec![]);
        let first = entries.ready().unwrap().start(vec![attachment()]);
        assert!(entries.ready().is_none());
        entries.finish(&first.message_id, Err("offline".into()));

        let second = entries.ready().unwrap().start(vec![]);
        assert_eq!(second.message_id, "local-2");
        assert_eq!(second.delivery, delivery);
        entries.finish(&second.message_id, Ok(receipt(placement)));
        assert_eq!(
            entries
                .messages()
                .map(|m| (m.id, m.delivery, m.notice))
                .collect::<Vec<_>>(),
            [
                ("local-1", delivery, Notice::Failed("offline")),
                ("local-2", delivery, Notice::Accepted),
            ]
        );
        assert_eq!(
            entries.messages().next().unwrap().attachments,
            &[attachment()]
        );
        assert!(entries.ready().is_none());

        entries.push(message(3, delivery), vec![]);
        assert_eq!(entries.ready().unwrap().start(vec![]).message_id, "local-3");
        entries.discard("local-1");
        assert!(entries.retry("local-1").is_none());
        assert!(entries.ready().is_none());
        assert!(matches!(
            entries.messages().last().unwrap().notice,
            Notice::Sending(_)
        ));
    }
}

#[test]
fn retry_checks_hold_their_place_but_a_failed_check_releases_the_next_send() {
    let mut entries = Deliveries::default();
    let empty = snapshot(json!([]), json!([]));
    for (number, delivery) in [(1, Delivery::Steer), (2, Delivery::Queue)] {
        entries.push(message(number, delivery), vec![]);
        let sent = entries.ready().unwrap().start(vec![]);
        entries.finish(&sent.message_id, Err("offline".into()));
    }
    entries.retry("local-1").unwrap();
    entries.retry("local-2").unwrap();
    entries.push(message(3, Delivery::Steer), vec![]);
    entries.checked("local-2", Some(10), Ok(&empty));
    assert!(entries.ready().is_none());
    entries.checked("local-1", Some(10), Err("lookup failed".into()));

    let second = entries.ready().unwrap().start(vec![]);
    assert_eq!(second.message_id, "local-2");
    assert_eq!(second.client_action_id, Uuid::from_u128(2));
    assert_eq!(second.delivery, Delivery::Queue);
    entries.retry("local-1").unwrap();
    entries.checked("local-1", Some(10), Ok(&empty));
    assert!(entries.ready().is_none());
    entries.finish("local-2", Ok(receipt("queued")));

    let retried = entries.ready().unwrap().start(vec![]);
    assert_eq!(retried.message_id, "local-1");
    assert_eq!(retried.client_action_id, Uuid::from_u128(1));
    assert_eq!(retried.delivery, Delivery::Steer);
    entries.finish("local-1", Ok(receipt("sent")));
    assert_eq!(
        entries.messages().map(|m| m.id).collect::<Vec<_>>(),
        ["local-1", "local-2", "local-3"]
    );
    assert_eq!(entries.ready().unwrap().start(vec![]).message_id, "local-3");
}

#[test]
fn a_failed_send_does_not_hide_a_later_steer_during_reconciliation() {
    let mut entries = Deliveries::default();
    entries.push(message(1, Delivery::Steer), vec![]);
    entries.ready().unwrap().start(vec![]);
    entries.finish("local-1", Err("lost receipt".into()));
    entries.push(message(2, Delivery::Steer), vec![]);
    entries.ready().unwrap().start(vec![attachment()]);

    let queue = snapshot(json!([{"id":"LOCAL-2","text":"temporary"}]), json!([]));
    entries.reconcile(&queue, QueueSnapshot::Ordinary);
    assert!(entries.shows_in_transcript(queue.queue().next().unwrap()));
    entries.finish("local-2", Ok(receipt("steered")));
    let waiting = snapshot(
        json!([
            {"id":"LOCAL-2","text":"summary","steered":true},
            {"id":"remote","text":"later steer","steered":true}
        ]),
        json!([]),
    );
    entries.reconcile(&waiting, QueueSnapshot::Visible);
    assert_eq!(
        entries
            .messages()
            .map(|m| (m.id, m.notice))
            .collect::<Vec<_>>(),
        [
            ("local-1", Notice::Failed("lost receipt")),
            ("LOCAL-2", Notice::WaitingOnTool),
            ("remote", Notice::WaitingOnTool),
        ]
    );

    let echo = snapshot(
        json!([]),
        json!([
            {"role":"user","messageId":"LOCAL-1"},
            {"role":"user","messageId":"remote"}
        ]),
    );
    entries.reconcile(&echo, QueueSnapshot::Ordinary);
    assert!(entries.retry("local-1").is_none());
    assert_eq!(entries.waiting_on_tool("local-2"), Some("LOCAL-2"));
    assert_eq!(super::only(&entries).attachments, &[attachment()]);
    assert!(entries.ready().is_none());
}

#[test]
fn duplicate_prompts_do_not_report_a_second_composer_send() {
    let mut messages = super::Deliveries::default();
    let original = super::prompt("original");
    assert!(messages.push(original.clone(), vec![]));
    assert!(!messages.push(super::prompt("original"), vec![]));
    let mut repeated = original;
    repeated.message_id = "other".into();
    assert!(!messages.push(repeated, vec![]));
    assert_eq!(super::only(&messages).id, "original");
    assert!(messages.push(super::prompt("fresh"), vec![]));
}
