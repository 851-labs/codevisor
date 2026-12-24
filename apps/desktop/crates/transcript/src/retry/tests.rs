use super::*;
use crate::{
    api::Page,
    rows::{self, Disclosure},
    tests::{assistant, page},
};
use serde_json::{Value, json};

fn user() -> Value {
    json!({
        "role":"user","id":"row","messageId":"original","sessionId":"chat","sequence":1,
        "text":"  Check the attached file.\n","isGenerating":false,"hasDetails":false,"revision":1,
        "attachments":[
            {"fileId":"a","name":"first.txt","mimeType":"text/plain","kind":"file","sizeBytes":8},
            {"fileId":"b","name":"second.png","mimeType":"image/png","kind":"image","sizeBytes":16}
        ]
    })
}

fn failure() -> Value {
    json!({
        "role":"assistant","id":"failed","sessionId":"CHAT","sequence":2,"text":"",
        "isGenerating":false,"hasDetails":false,"revision":1,"retryable":true,
        "stopReason":"end_turn","stopKind":"harnessFailed","stopDetail":"Connection lost"
    })
}

fn load(page: Page) -> History {
    let mut history = History::default();
    install(&mut history, page);
    history
}

fn install(history: &mut History, page: Page) {
    history.snapshot_at(page, "2026-01-01T00:00:00Z".parse().unwrap());
}

fn candidate(history: &History) -> Option<RetryTurn> {
    let last = history.turns.last()?;
    let prompt = history.retry_prompt(last, false)?;
    RetryTurn::from_prompt(&last.item, &prompt.item)
}

#[test]
fn resends_the_unmodified_user_message_and_ordered_attachments_even_without_text() {
    for text in ["  Check the attached file.\n", ""] {
        let mut prompt = user();
        prompt["text"] = text.into();
        let files = serde_json::from_value(prompt["attachments"].clone()).unwrap();
        let mut failed = failure();
        failed.as_object_mut().unwrap().remove("retryable");
        let history = load(page(vec![prompt, failed], 1, None));
        assert_eq!(
            history.retry_assistant_id(Some("failed"), 3, false),
            Some("failed")
        );
        assert_eq!(
            candidate(&history),
            Some(RetryTurn {
                assistant_id: "failed".into(),
                message_id: "original".into(),
                text: text.into(),
                attachments: files,
            })
        );
    }
}

#[test]
fn a_retryable_flag_without_detail_does_not_create_an_empty_error_row() {
    let mut failed = failure();
    failed["stopKind"] = Value::Null;
    failed["stopDetail"] = Value::Null;
    let history = load(page(vec![user(), failed], 1, None));
    assert_eq!(
        history.retry_assistant_id(Some("failed"), 3, false),
        Some("failed")
    );
    let rows = rows::project(&history, &Disclosure::default());
    assert!(!rows.iter().any(|row| row.kind == Kind::Error));
}

#[test]
fn runner_retries_only_complete_text_prompts_without_attachments() {
    for text in ["Review this", ""] {
        let mut prompt = user();
        prompt["text"] = text.into();
        let history = load(page(vec![prompt, failure()], 1, None));
        let failed = &history.turns[1];
        assert!(history.retry_prompt(failed, true).is_none());
        assert!(history.retry_prompt(failed, false).is_some());
    }
    let mut prompt = user();
    prompt["attachments"] = json!([]);
    prompt["text"] = "Review this".into();
    let history = load(page(vec![prompt.clone(), failure()], 2, None));
    let retry = history.retry_prompt(&history.turns[1], true).unwrap();
    assert_eq!(retry.item.text, "Review this");
    prompt["textResource"] = json!({"itemId":"row","entryKey":"message::original",
        "fields":[{"encoding":"text","name":"text","revision":2,"sizeBytes":50000}]});
    let clipped = load(page(vec![prompt, failure()], 3, None).inline_only());
    assert!(clipped.retry_prompt(&clipped.turns[1], true).is_none());
}

#[test]
fn matching_sign_in_errors_override_otherwise_retryable_details() {
    for kind in [Some("harnessFailed"), Some("forbidden"), None] {
        let mut failed = failure();
        failed["stopKind"] = json!(kind);
        failed["retryable"] = false.into();
        let mut history = load(page(vec![user(), failed], 1, None));
        assert!(candidate(&history).is_some(), "{kind:?}");
        history.apply_account_event("session.authRequired", &json!({"detail":"Connection lost"}));
        assert!(candidate(&history).is_none(), "{kind:?}");
        assert_eq!(history.retry_assistant_id(Some("failed"), 3, false), None);
    }
}

#[test]
fn markers_never_become_prompts_or_displace_the_latest_failed_turn() {
    for fields in [
        json!({"origin":"event"}),
        json!({"origin":"fork"}),
        json!({"sentByAgentId":"agent"}),
    ] {
        let mut marker = user();
        marker
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        marker["messageId"] = "marker".into();
        marker["id"] = "before".into();
        marker["sequence"] = 2.into();
        let mut failed = failure();
        failed["sequence"] = 3.into();
        let mut after = marker.clone();
        after["id"] = "after".into();
        after["sequence"] = 4.into();
        let history = load(page(vec![user(), marker, failed, after], 1, None));
        assert_eq!(history.retry_assistant_id(None, 5, false), Some("failed"));
        assert_eq!(history.retry_assistant_id(None, 6, false), None);
        assert_eq!(history.retry_assistant_id(Some("other"), 5, false), None);
        let prompt = history.retry_prompt(&history.turns[2], false).unwrap();
        assert_eq!(prompt.item.message_id.as_deref(), Some("original"));
        assert!(history.retry_prompt(&history.turns[3], false).is_none());
    }
}

#[test]
fn rejects_unsafe_prompt_sources_partial_bodies_and_malformed_attachments() {
    for changes in [
        json!({"messageId":null}),
        json!({"messageId":"  "}),
        json!({"sessionId":"different"}),
        json!({"sequence":2}),
        json!({"origin":"event"}),
        json!({"origin":"fork"}),
        json!({"sentByAgentId":"other"}),
        json!({"sentByAgentMachineId":"other"}),
        json!({"attribution":{"kind":"app","plugin":"app"}}),
        json!({"text":"  ","attachments":[]}),
        json!({"text":"🦐","textResource":{"itemId":"row","entryKey":"text",
            "fields":[{"encoding":"text","name":"text","revision":2,"sizeBytes":6}]}}),
        json!({"attachments":[{"fileId":"../a","kind":"file","name":"a","mimeType":"text/plain"}]}),
        json!({"attachments":[{"fileId":"a","kind":"unknown","name":"a","mimeType":"text/plain"}]}),
    ] {
        let mut prompt = user();
        prompt
            .as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        assert_eq!(
            candidate(&load(page(vec![prompt, failure()], 1, None))),
            None,
            "{changes}"
        );
    }
}

#[test]
fn rejects_missing_failure_signals_unsafe_stops_and_newer_or_running_turns() {
    for changes in [
        json!({"retryable":false,"stopDetail":null}),
        json!({"stopDetail":" "}),
        json!({"compaction":"failed"}),
        json!({"isGenerating":true}),
        json!({"stopReason":"cancelled"}),
        json!({"stopReason":"max_tokens"}),
        json!({"stopKind":"authRequired"}),
        json!({"stopKind":"pausedForUpdate"}),
        json!({"stopKind":"usageLimit"}),
        json!({"stopKind":"interrupted"}),
        json!({"stopKind":"future"}),
    ] {
        let mut failed = failure();
        failed
            .as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        assert_eq!(
            candidate(&load(page(vec![user(), failed], 1, None))),
            None,
            "{changes}"
        );
    }
    for items in [
        vec![failure()],
        vec![user(), failure(), user()],
        vec![user(), failure(), assistant("running", 3)],
        vec![assistant("running", 0), user(), failure()],
    ] {
        assert_eq!(candidate(&load(page(items, 1, None))), None);
    }
}

#[test]
fn a_new_prompt_in_either_snapshot_blocks_the_old_failure() {
    let history = load(page(vec![user(), failure()], 1, None));
    assert_eq!(history.retry_assistant_id(None, 4, false), None);
    assert_eq!(history.retry_assistant_id(Some("older"), 3, false), None);

    let mut next = user();
    next["id"] = "next".into();
    next["messageId"] = "new".into();
    next["sequence"] = 3.into();
    let mut failed = failure();
    failed["id"] = "failed-again".into();
    failed["sequence"] = 4.into();
    let mut items = vec![user(), failure(), next];
    let history = load(page(items.clone(), 2, None));
    assert_eq!(history.retry_assistant_id(Some("failed"), 3, false), None);
    assert_eq!(history.retry_assistant_id(None, 4, false), None);
    items.push(failed);
    let history = load(page(items.clone(), 3, None));
    assert_eq!(candidate(&history).unwrap().message_id, "new");
    items[2]["textResource"] = json!({"itemId":"next","entryKey":"message::new",
        "fields":[{"encoding":"text","name":"text","revision":2,"sizeBytes":50000}]});
    assert_eq!(candidate(&load(page(items, 4, None))), None);
}

#[test]
fn never_crosses_an_unrelated_turn_and_exposes_only_the_last_failure() {
    let mut next = failure();
    next["id"] = "retry".into();
    next["sequence"] = 3.into();
    let history = load(page(vec![user(), failure(), next.clone()], 1, None));
    assert!(history.retry_prompt(&history.turns[1], false).is_none());
    assert_eq!(candidate(&history).unwrap().assistant_id, "retry");
    let rows = rows::project(&history, &Disclosure::default());
    let errors: Vec<_> = rows.iter().filter(|row| row.kind == Kind::Error).collect();
    assert_eq!(errors.len(), 1);
    assert_eq!(errors[0].turn.item.id, "retry");
    let mut unrelated = failure();
    unrelated["retryable"] = false.into();
    unrelated["stopDetail"] = Value::Null;
    assert_eq!(
        candidate(&load(page(vec![user(), unrelated, next], 2, None))),
        None
    );
}

#[test]
fn snapshot_revalidates_gates_and_changed_prompts_even_at_the_same_revision() {
    for field in ["hasNewer", "updateGate", "autoResume", "pendingQuestion"] {
        let mut snapshot = json!({"items":[user(),failure()],"eventCursor":1});
        snapshot[field] = match field {
            "hasNewer" => true.into(),
            "pendingQuestion" => {
                json!({"questionId":"q","questions":[{"id":"a","question":"Which?","options":[],"allowsOther":true}]})
            }
            _ => json!({}),
        };
        assert_eq!(
            candidate(&load(serde_json::from_value(snapshot).unwrap())),
            None,
            "{field}"
        );
    }
    let mut history = load(page(vec![user(), failure()], 1, None));
    let old_failed = history.turns[1].clone();
    let old_user = history.turns[0].clone();
    let mut prompt = user();
    prompt["messageId"] = "corrected".into();
    install(&mut history, page(vec![prompt, failure()], 2, None));
    assert!(!Arc::ptr_eq(&old_user, &history.turns[0]));
    assert_eq!(candidate(&history).unwrap().message_id, "corrected");
    let mut turn = failure();
    turn.as_object_mut().unwrap().remove("retryable");
    install(&mut history, page(vec![user(), turn.clone()], 3, None));
    assert!(history.retry_prompt(&old_failed, false).is_none());
    assert_eq!(candidate(&history).unwrap().message_id, "original");
    turn["stopDetail"] = Value::Null;
    install(&mut history, page(vec![user(), turn], 4, None));
    assert_eq!(candidate(&history), None);
}
