mod summary;

use super::*;
use crate::{
    BotState,
    action::{Receipt, SessionApi},
    outbox::{Notice, QueueSnapshot},
    session::{Attachment, Detail},
};
use desktop_core::Client;
use serde_json::{Value, json};
use std::{cell::RefCell, rc::Rc};

type Writes = Rc<RefCell<Vec<OutboxSnapshot>>>;

fn outbox(session: &str) -> Outbox {
    let client = Client::new("https://example.invalid", None).unwrap();
    Outbox::new(SessionApi::new(client, session))
}

fn bind(outbox: &mut Outbox, machine: &str, saved: Option<OutboxSnapshot>) -> Writes {
    let writes = Writes::default();
    let sink = writes.clone();
    outbox.bind(
        machine,
        saved,
        None,
        Box::new(move |snapshot| sink.borrow_mut().push(snapshot.clone())),
        |_| panic!("A completed upload must not create a local file"),
    );
    writes
}

fn publish(outbox: &mut Outbox) {
    outbox
        .persistence
        .publish(&outbox.entries, outbox.next_sequence, |_| unreachable!());
}

fn prompt(number: u128, delivery: Delivery) -> Prompt {
    let message = Uuid::from_u128(number);
    Prompt {
        plan: None,
        message_id: message.to_string(),
        client_action_id: if delivery.is_bot() {
            message
        } else {
            Uuid::from_u128(100 + number)
        },
        text: "same text".into(),
        attachments: Vec::new(),
        delivery,
    }
}

fn file(id: &str) -> Attachment {
    Attachment {
        file_id: id.into(),
        name: format!("{id}.png"),
        mime_type: "image/png".into(),
        size_bytes: 42,
        kind: "image".into(),
    }
}

fn detail(queue: Value, items: Value) -> Detail {
    serde_json::from_value(json!({
        "session":{"id":"chat"}, "eventCursor":9, "promptQueue":queue, "items":items
    }))
    .unwrap()
}

fn accepted() -> Receipt {
    serde_json::from_value(json!({"accepted":true,"delivered":"sent"})).unwrap()
}

#[test]
fn restart_keeps_the_wire_identity_and_uploads_until_an_explicit_verified_retry() {
    for delivery in [
        Delivery::Queue,
        Delivery::Steer,
        Delivery::Bot {
            after_sequence: Some(31),
        },
    ] {
        let mut live = outbox("chat");
        let writes = bind(&mut live, "machine", None);
        let mut message = prompt(1, delivery);
        if delivery == Delivery::Queue {
            message.text.clear();
        }
        let id = message.message_id.clone();
        live.next_sequence = 14;
        live.entries.push(message, vec![]);
        let sent = live.entries.ready().unwrap().start(vec![file("photo")]);
        publish(&mut live);
        live.entries.finish(&id, Err("lost receipt".into()));
        publish(&mut live);
        assert_eq!(writes.borrow().len(), 1);
        let bytes = serde_json::to_vec(&writes.borrow()[0]).unwrap();
        let mut restored = outbox("chat");
        let changes = bind(
            &mut restored,
            "machine",
            Some(serde_json::from_slice(&bytes).unwrap()),
        );
        restored.next_sequence = 200;
        assert_eq!(restored.retry_from(), 14);
        let item = restored.entries.messages().next().unwrap();
        assert_eq!(item.delivery, delivery);
        assert_eq!(item.attachments, &[file("photo")]);
        assert!(matches!(item.notice, Notice::Failed(_)));
        assert!(restored.entries.ready().is_none());
        assert!(restored.entries.retry(&id).is_some());
        assert!(restored.entries.ready().is_none());
        restored
            .entries
            .checked(&id, Some(9), Ok(&detail(json!([]), json!([]))));
        let retry = restored.entries.ready().unwrap().start(vec![]);
        assert_eq!(
            serde_json::to_value(retry).unwrap(),
            serde_json::to_value(sent).unwrap()
        );
        restored.entries.finish(&id, Ok(accepted()));
        publish(&mut restored);
        assert_eq!(changes.borrow().len(), 1);
        assert!(changes.borrow()[0].is_empty());
        assert!(restored.entries.retry(&id).is_none());
    }
}

#[test]
fn unstaged_files_need_reselection_and_bot_placeholders_are_not_saved() {
    let mut message = prompt(
        2,
        Delivery::Bot {
            after_sequence: None,
        },
    );
    let mut interrupted = Chip::interrupted("file".into());
    interrupted.replace_file("/private/selected/second.png".into());
    let mut files = [
        Chip::uploaded(file("first")),
        interrupted,
        Chip::uploaded(file("third")),
    ];
    message.attachments = files
        .iter()
        .enumerate()
        .map(|(index, file)| file.pending_attachment(&message.message_id, index))
        .collect();
    let saved = SavedPrompt::capture(&message, files.iter().map(Upload::capture));
    let data = serde_json::to_string(&saved).unwrap();
    assert!(!data.contains("private"));
    assert!(!data.contains("pending-"));
    let restored = serde_json::from_str::<SavedPrompt>(&data)
        .unwrap()
        .restore(false, None)
        .unwrap();
    assert_eq!(restored.files[0].attachment(), Some(&file("first")));
    assert_eq!(restored.files[2].attachment(), Some(&file("third")));
    assert!(restored.files[1].needs_file());
    assert_eq!(restored.files[1].display_name(), "second.png");
    assert!(restored.files[1].attachment().is_none());
    assert!(restored.files[1].error().is_some());
    files[1] = Chip::uploaded(file("second"));
    let complete = SavedPrompt::capture(&message, files.iter().map(Upload::capture))
        .restore(false, None)
        .unwrap();
    assert!(complete.files.is_empty());
    assert_eq!(
        complete.prompt.attachments,
        [file("first"), file("second"), file("third")]
    );
}

#[test]
fn rehydration_is_scoped_deduplicated_and_cannot_resurrect_a_discarded_send() {
    let message = prompt(10, Delivery::Steer);
    let saved = SavedPrompt::capture(&message, std::iter::empty());
    let mut duplicate = saved.clone();
    duplicate.message_id.make_ascii_uppercase();
    duplicate.client_action_id = Uuid::from_u128(99);
    let mut other = saved.clone();
    other.message_id = Uuid::from_u128(88).to_string();
    let snapshot = OutboxSnapshot {
        machine: "first".into(),
        session: "chat".into(),
        messages: vec![saved, duplicate, other],
        ..Default::default()
    };
    for (machine, session) in [("second", "chat"), ("first", "other")] {
        let mut wrong = outbox(session);
        let writes = bind(&mut wrong, machine, Some(snapshot.clone()));
        publish(&mut wrong);
        assert!(wrong.entries.is_empty());
        assert!(writes.borrow().is_empty());
    }
    let mut current = outbox("chat");
    let writes = bind(&mut current, "first", Some(snapshot.clone()));
    assert_eq!(current.entries.messages().count(), 1);
    current.entries.discard(&message.message_id);
    publish(&mut current);
    assert!(writes.borrow().last().unwrap().is_empty());
    let _ = bind(&mut current, "first", Some(snapshot));
    assert!(current.entries.is_empty());
}

#[test]
fn runner_restart_and_rollback_preserve_distinct_messages_and_recheck_all_history() {
    let mut inbox = outbox("chat");
    inbox.entries = Deliveries::new(true);
    let saved = |id: &str| {
        let mut message = prompt(3, Delivery::Queue);
        message.message_id = id.into();
        SavedPrompt::capture(&message, std::iter::empty())
    };
    let snapshot = OutboxSnapshot {
        machine: "sandbox".into(),
        session: "chat".into(),
        from_sequence: 500,
        messages: vec![saved("a"), saved("A"), saved("a")],
    };
    let writes = bind(&mut inbox, "sandbox", Some(snapshot));
    assert_eq!(inbox.entries.messages().count(), 2);
    inbox.persistence.rewind();
    inbox.persistence.rewind();
    assert_eq!(writes.borrow().len(), 1);
    assert_eq!(inbox.retry_from(), 0);
    assert_eq!(writes.borrow()[0].from_sequence, 0);
    let mut queue = detail(
        json!([{"sessionId":"chat","text":"edited","id":"A"}]),
        json!([]),
    );
    queue.runner = true;
    inbox.entries.reconcile(&queue, QueueSnapshot::Ordinary);
    let mut messages = inbox.entries.messages();
    assert_eq!(messages.next().unwrap().id, "a");
    assert!(messages.next().is_none());
}

#[test]
fn runner_rollback_retires_old_confirmations_but_keeps_unsent_work() {
    let mut entries = Deliveries::new(true);
    let sent = prompt(1, Delivery::Steer);
    let failed = prompt(2, Delivery::Queue);
    let waiting = prompt(3, Delivery::Queue);
    let failed_id = failed.message_id.clone();
    let waiting_id = waiting.message_id.clone();
    entries.push(sent, vec![]);
    entries.push(failed, vec![]);
    entries.push(waiting, vec![]);
    let first = entries.ready().unwrap().start(vec![]);
    entries.finish(&first.message_id, Ok(accepted()));
    entries.ready().unwrap().start(vec![]);
    entries.finish(&failed_id, Err("offline".into()));
    entries.forget_confirmations();
    assert_eq!(
        entries
            .messages()
            .map(|entry| (entry.id, entry.notice))
            .collect::<Vec<_>>(),
        [
            (failed_id.as_str(), Notice::Failed("offline")),
            (waiting_id.as_str(), Notice::Waiting)
        ]
    );
    assert_eq!(
        entries.ready().unwrap().start(vec![]).message_id,
        waiting_id
    );
    assert!(entries.request(&failed_id).is_some());
}

#[test]
fn restored_runner_attachments_can_only_be_discarded() {
    let mut entries = Deliveries::new(true);
    let mut message = prompt(9, Delivery::Queue);
    message.attachments.push(file("photo"));
    assert!(Runner::prompt(&message).is_err());
    let id = message.message_id.clone();
    entries.insert(message, Vec::new(), Some("unconfirmed".into()));
    assert!(!entries.messages().next().unwrap().can_retry(true));
    assert!(entries.retry(&id).is_none());
    assert!(entries.ready().is_none());
    entries.discard(&id);
    assert!(entries.is_empty());
}

#[test]
fn a_runner_rejects_invalid_ids_without_normalizing_valid_ones() {
    let mut message = prompt(1, Delivery::Steer);
    for id in [String::new(), "🦐".repeat(101)] {
        message.message_id = id;
        assert!(Runner::prompt(&message).is_err());
        assert!(
            SavedPrompt::capture(&message, std::iter::empty())
                .restore(true, None)
                .is_none()
        );
    }
    message.message_id = " A ".into();
    let saved = SavedPrompt::capture(&message, std::iter::empty());
    assert_eq!(saved.restore(true, None).unwrap().prompt.message_id, " A ");
}

#[test]
fn a_fresh_send_can_pass_restored_work_but_a_retry_cannot_overtake_an_active_send() {
    let first = prompt(1, Delivery::Queue);
    let second = prompt(2, Delivery::Steer);
    let mut inbox = outbox("chat");
    let snapshot = OutboxSnapshot {
        machine: "machine".into(),
        session: "chat".into(),
        messages: [&first, &second]
            .into_iter()
            .map(|item| SavedPrompt::capture(item, std::iter::empty()))
            .collect(),
        ..Default::default()
    };
    let writes = bind(&mut inbox, "machine", Some(snapshot));
    inbox.entries.retry(&first.message_id).unwrap();
    inbox
        .entries
        .checked(&first.message_id, None, Err("offline".into()));
    let fresh = prompt(3, Delivery::Steer);
    inbox.entries.push(fresh.clone(), vec![]);
    assert_eq!(
        inbox.entries.ready().unwrap().start(vec![]).message_id,
        fresh.message_id
    );
    inbox.entries.retry(&second.message_id).unwrap();
    inbox
        .entries
        .checked(&second.message_id, None, Ok(&detail(json!([]), json!([]))));
    assert!(inbox.entries.ready().is_none());
    inbox.entries.finish(&fresh.message_id, Ok(accepted()));
    assert_eq!(
        inbox.entries.ready().unwrap().start(vec![]).message_id,
        second.message_id
    );
    inbox.entries.reconcile(
        &detail(json!([{"id":second.message_id,"text":"second"}]), json!([])),
        QueueSnapshot::Visible,
    );
    publish(&mut inbox);
    assert!(inbox.entries.ready().is_none());
    assert_eq!(writes.borrow()[0].messages.len(), 1);
    assert_eq!(writes.borrow()[0].messages[0].message_id, first.message_id);
}

#[test]
fn reset_revokes_the_writer_and_old_panes_cannot_rebind_or_finish_their_send() {
    let mut old = outbox("chat");
    old.bot = BotState::Ordinary;
    let writes = bind(&mut old, "machine", None);
    old.entries.push(prompt(1, Delivery::Steer), vec![]);
    let sending = old.entries.ready().unwrap().start(vec![]);
    old.entries.push(prompt(2, Delivery::Queue), vec![]);
    publish(&mut old);
    let snapshot = writes.borrow()[0].clone();
    assert_eq!(snapshot.messages.len(), 2);
    old.invalidate();
    assert!(!old.active());
    assert!(!old.bot.writable());
    assert!(old.entries.is_empty());
    let stale = bind(&mut old, "machine", Some(snapshot));
    old.entries.finish(&sending.message_id, Ok(accepted()));
    publish(&mut old);
    assert!(old.entries.is_empty());
    assert_eq!(writes.borrow().len(), 1);
    assert!(stale.borrow().is_empty());
}

#[test]
fn plan_recovery_retains_the_original_approval_and_never_uses_an_attachment_or_runner() {
    let mut outgoing = prompt(77, Delivery::Steer);
    outgoing.plan = Some(
        serde_json::from_value(json!({
            "approval":{"session":"chat","assistant":Uuid::from_u128(18),"cursor":34,"mode":"plan"},
            "exit":{"from":"plan","target":{"mode":"default"},"clientActionId":Uuid::from_u128(98)}
        }))
        .unwrap(),
    );
    let saved = SavedPrompt::capture(&outgoing, std::iter::empty());
    let mut restored: SavedPrompt =
        serde_json::from_slice(&serde_json::to_vec(&saved).unwrap()).unwrap();
    let retry = restored.restore(false, None).unwrap().prompt;
    assert_eq!(retry.plan, outgoing.plan);
    assert_eq!(retry.client_action_id, outgoing.client_action_id);
    assert_eq!(retry.message_id, outgoing.message_id);
    assert!(restored.restore(true, None).is_none());
    restored.delivery = Delivery::Bot {
        after_sequence: None,
    };
    assert!(restored.restore(false, None).is_none());
    restored.delivery = Delivery::Steer;
    restored.uploads.push(Upload::Completed(file("unexpected")));
    assert!(restored.restore(false, None).is_none());
}

#[test]
fn interruption_keeps_the_staged_file_between_completed_server_uploads() {
    let original = prompt(81, Delivery::Queue);
    let staged = crate::staging::StagedFile {
        id: Uuid::from_u128(65),
        name: "notes.txt".into(),
    };
    let saved = SavedPrompt::capture(
        &original,
        [
            Upload::Completed(file("first")),
            Upload::Staged {
                scope: "machine and session".into(),
                file: staged.clone(),
            },
            Upload::Completed(file("third")),
        ]
        .into_iter(),
    );
    let restored: SavedPrompt =
        serde_json::from_slice(&serde_json::to_vec(&saved).unwrap()).unwrap();
    assert_eq!(restored, saved);
    let ready = restored.restore(false, None).unwrap();
    assert_eq!(ready.prompt.client_action_id, original.client_action_id);
    assert_eq!(ready.files[0].attachment(), Some(&file("first")));
    assert!(ready.files[1].needs_file());
    assert_eq!(ready.files[2].attachment(), Some(&file("third")));
    let again = SavedPrompt::capture(&ready.prompt, ready.files.iter().map(Upload::capture));
    assert_eq!(again, saved);
}

#[test]
fn only_current_detail_can_change_the_session_gate_or_harness() {
    let mut state = outbox("chat");
    bind(&mut state, "machine", None);
    let mut held = detail(json!([]), json!([]));
    held.session.harness_id = "codex".into();
    held.update_gate = Some(crate::session::UpdateGate {
        harness_name: "Codex".into(),
    });
    assert!(state.install(&held));
    assert!(state.paused());
    assert_eq!(state.updating().as_deref(), Some("Codex"));
    let mut released = detail(json!([]), json!([]));
    released.session.harness_id = "pi".into();
    released.event_cursor -= 1;
    assert!(!state.install(&released));
    assert_eq!(state.harness, "codex");
    assert!(state.paused());
    released.event_cursor += 2;
    released.session.id = "wrong".into();
    assert!(!state.install(&released));
    assert!(state.paused());
    released.session.id = "chat".into();
    assert!(state.install(&released));
    assert_eq!(state.harness, "pi");
    assert!(!state.paused());
}
