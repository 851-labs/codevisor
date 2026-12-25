use super::*;
use crate::{action::Delivery, outbox::QueueSnapshot, session::Detail};
use serde_json::{Value, json};

fn conversation() -> Value {
    json!({
        "id":"chat","workspaceId":"work","title":"A","createdAt":"start",
        "serverId":"server","projectId":"project","harnessId":"codex"
    })
}

fn snapshot(change: Value) -> Detail {
    let mut chat = conversation();
    chat.as_object_mut()
        .unwrap()
        .extend(change.as_object().unwrap().clone());
    let mut current: Detail = serde_json::from_value(json!({
        "session":chat, "items":[], "promptQueue":[],"eventCursor":20
    }))
    .unwrap();
    current.runner = true;
    current
}

fn draft(text: &str) -> ComposerDraft {
    ComposerDraft::default().with_prompt(text.to_owned(), Default::default())
}

fn restore(saved: &OutboxSnapshot) -> Deliveries {
    let mut entries = Deliveries::new(true);
    for message in &saved.messages {
        let entry = message.restore(true, None).unwrap();
        assert!(entries.insert(entry.prompt, Vec::new(), Some(entry.reason)));
    }
    entries
}

fn waiting() -> (Deliveries, String) {
    let mut saved = OutboxSnapshot::default();
    let message = saved
        .queue_wake("machine", "chat", &draft("note"), true)
        .unwrap();
    let id = message.saved.message_id.clone();
    let mut entries = restore(&saved);
    let session = serde_json::from_value(conversation()).unwrap();
    assert!(message.activate(&mut entries, &session));
    assert!(entries.ready().is_none());
    (entries, id)
}

#[test]
fn only_the_just_submitted_message_gets_automatic_delivery_after_reopening() {
    let mut saved = OutboxSnapshot::default();
    let old = saved
        .queue_wake("machine", "chat", &draft("before"), true)
        .unwrap();
    let pending = saved
        .queue_wake("machine", "chat", &draft("  next  "), true)
        .unwrap();
    let stored = serde_json::to_vec(&saved).unwrap();
    let mut entries = restore(&serde_json::from_slice(&stored).unwrap());
    let current = snapshot(json!({"title":"Renamed"}));
    assert!(!entries.finish_wake(Some(&current)));
    assert!(entries.ready().is_none());
    let original = pending.saved.clone();
    assert!(pending.activate(
        &mut entries,
        &serde_json::from_value(conversation()).unwrap()
    ));
    assert!(entries.ready().is_none());
    assert!(entries.finish_wake(Some(&current)));
    assert!(!entries.finish_wake(Some(&current)));
    let sent = entries.ready().unwrap().start(vec![]);
    assert_eq!(sent.text, "next");
    assert_eq!(sent.message_id, original.message_id);
    assert_eq!(sent.client_action_id, original.client_action_id);
    assert_eq!(sent.delivery, Delivery::Queue);
    assert!(matches!(
        entries.request(&old.saved.message_id).unwrap().state,
        Attempt::Failed(_)
    ));
}

#[test]
fn missing_or_different_session_details_only_allow_manual_retry() {
    for change in [
        json!({"id":"other"}),
        json!({"workspaceId":"other"}),
        json!({"workspaceId":null}),
        json!({"projectId":"other"}),
        json!({"createdAt":"later"}),
        json!({"serverId":"other"}),
        json!({"harnessId":"other"}),
        json!({"isArchived":true}),
    ] {
        let (mut entries, id) = waiting();
        assert!(entries.finish_wake(Some(&snapshot(change))));
        assert!(entries.ready().is_none());
        assert!(matches!(
            entries.request(&id).unwrap().state,
            Attempt::Failed(_)
        ));
        assert!(!entries.finish_wake(Some(&snapshot(json!({})))));
    }
    let (mut entries, id) = waiting();
    assert!(entries.finish_wake(None));
    assert!(!entries.finish_wake(Some(&snapshot(json!({})))));
    assert!(entries.retry(&id).is_some());
}

#[test]
fn cancellation_and_early_echoes_cannot_be_undone_by_a_late_open() {
    let (mut entries, id) = waiting();
    entries.cancel_waiting(&id);
    let mut current = snapshot(json!({}));
    assert!(!entries.finish_wake(Some(&current)));
    assert!(entries.is_empty());

    let (mut entries, id) = waiting();
    current
        .prompt_queue
        .push(serde_json::from_value(json!({"id":id,"sessionId":"chat","text":"note"})).unwrap());
    entries.finish_wake(Some(&current));
    entries.reconcile(&current, QueueSnapshot::Visible);
    assert!(entries.ready().is_none());
    assert!(entries.is_empty());
}

#[test]
fn changed_messages_and_other_chats_cannot_reuse_a_wake() {
    let mut saved = OutboxSnapshot::default();
    let message = saved
        .queue_wake("machine", "chat", &draft("A"), true)
        .unwrap();
    assert!(
        saved
            .queue_wake("other", "chat", &draft("B"), true)
            .is_err()
    );
    assert!(
        saved
            .queue_wake("machine", "other", &draft("B"), true)
            .is_err()
    );
    saved.messages[0].text = "changed".into();
    assert!(!message.pending(&saved));
    let mut entries = restore(&saved);
    assert!(!message.activate(
        &mut entries,
        &serde_json::from_value(conversation()).unwrap()
    ));
    assert!(entries.ready().is_none());
}

#[test]
fn unsupported_content_stays_out_of_the_wake_outbox() {
    let mut saved = OutboxSnapshot::default();
    let goal = ComposerDraft::unsent("goal".into(), true, &[], "");
    for value in [draft("\u{feff} "), draft(&"🦀".repeat(500_001)), goal] {
        assert!(saved.queue_wake("machine", "chat", &value, true).is_err());
        assert!(saved.is_empty());
    }
}

#[test]
fn over_limit_encoded_text_cannot_wake_a_sandbox_or_replace_an_earlier_message() {
    let mut snapshot = OutboxSnapshot::default();
    snapshot
        .queue_wake("m", "c", &draft("short"), true)
        .unwrap();
    let original = snapshot.clone();
    for text in [
        "🌱".repeat(500_000),
        "雪".repeat(700_000),
        "\n".repeat(999_997) + "a",
    ] {
        let text = "a".to_string() + &text;
        assert!(snapshot.queue_wake("m", "c", &draft(&text), true).is_err());
        assert_eq!(snapshot, original);
    }
}

#[test]
fn independently_queued_messages_wait_together_and_send_in_order() {
    let mut saved = OutboxSnapshot::default();
    let first = saved
        .queue_wake("machine", "chat", &draft("one"), true)
        .unwrap();
    let second = saved
        .queue_wake("machine", "chat", &draft("two"), true)
        .unwrap();
    let mut entries = restore(&saved);
    let session = serde_json::from_value(conversation()).unwrap();
    assert!(first.activate(&mut entries, &session));
    assert!(second.activate(&mut entries, &session));
    assert!(entries.ready().is_none());
    assert!(entries.finish_wake(Some(&snapshot(json!({})))));
    let prompt = entries.ready().unwrap().start(vec![]);
    assert_eq!(prompt.text, "one");
    assert!(entries.ready().is_none());
    entries.finish(&prompt.message_id, Err("failed while sending".into()));
    assert_eq!(entries.ready().unwrap().start(vec![]).text, "two");
}

#[test]
fn changing_the_expected_session_or_withdrawing_a_message_during_reopen_does_not_send_it() {
    let mut saved = OutboxSnapshot::default();
    let first = saved
        .queue_wake("machine", "chat", &draft("one"), true)
        .unwrap();
    let second = saved
        .queue_wake("machine", "chat", &draft("two"), true)
        .unwrap();
    let mut entries = restore(&saved);
    let session = serde_json::from_value(conversation()).unwrap();
    let ignored = first.saved.message_id.clone();
    assert!(first.activate(&mut entries, &session));
    let mut foreign = conversation();
    foreign["createdAt"] = json!("new");
    assert!(!second.activate(&mut entries, &serde_json::from_value(foreign).unwrap()));
    entries.cancel_waiting(&ignored);
    assert!(!entries.finish_wake(Some(&snapshot(json!({})))));
    assert!(entries.ready().is_none());
}
