use super::*;
use serde_json::json;

#[test]
fn runner_messages_are_limited_to_one_million_utf16_units() {
    let mut text = "a".repeat(999_998);
    text.push('🐚');
    assert!(validate_runner_message(&text, false).is_ok());
    text.push('a');
    assert!(validate_runner_message(&text, false).is_err());
}

#[test]
fn runner_messages_require_text_and_never_ignore_attachments() {
    for blank in ["", " \t\n", "\u{feff} "] {
        assert!(validate_runner_message(blank, false).is_err());
    }
    assert_eq!(
        validate_runner_message("keep my file", true),
        Err(RUNNER_ATTACHMENTS_UNAVAILABLE)
    );
}

#[test]
fn queued_save_never_submits_a_partial_upload_or_overwrites_a_consumed_item() {
    let detail = serde_json::from_value(json!({
        "eventCursor":1,"session":{},"promptQueue":[
            {"id":"queued","text":"edit me"},
            {"id":"steered","text":"working","steered":true}
        ]
    }))
    .unwrap();
    let file: Attachment = serde_json::from_value(json!({
        "fileId":"a","name":"a.txt","kind":"file","mimeType":"text/plain","sizeBytes":44
    }))
    .unwrap();
    let ready = Transfer::Ready(file.clone());
    assert_eq!(
        QueueSave::prepare(
            "queued",
            None,
            &detail,
            [&ready, &Transfer::Uploading].into_iter()
        ),
        QueueSave::Waiting
    );
    assert_eq!(
        QueueSave::prepare(
            "queued",
            None,
            &detail,
            [
                &Transfer::Uploading,
                &Transfer::Failed("upload failed".into())
            ]
            .into_iter()
        ),
        QueueSave::Failed
    );
    assert_eq!(
        QueueSave::prepare("queued", None, &detail, [&ready].into_iter()),
        QueueSave::Update(vec![file.clone()])
    );
    for id in ["removed", "steered"] {
        assert_eq!(
            QueueSave::prepare(id, None, &detail, [&ready].into_iter()),
            QueueSave::Requeue
        );
    }
}

#[test]
fn editing_a_consumed_runner_item_never_creates_a_second_prompt() {
    let mut detail: Detail = serde_json::from_value(json!({
        "eventCursor":1,"session":{"id":"chat"},
        "promptQueue":[{"id":"queued","sessionId":"chat","text":"edit me"}]
    }))
    .unwrap();
    detail.runner = true;
    let prepare = |detail: &Detail| QueueSave::prepare("queued", None, detail, std::iter::empty());
    assert_eq!(prepare(&detail), QueueSave::Update(Vec::new()));
    detail.prompt_queue.clear();
    assert_eq!(prepare(&detail), QueueSave::SourceChanged);
    detail.runner = false;
    assert_eq!(prepare(&detail), QueueSave::Requeue);
}

#[test]
fn edits_cannot_requeue_a_consumed_app_message_as_the_user_or_replace_another_source() {
    let via = json!({"kind":"app","viewId":"one","plugin":"Charts"});
    let detail: Detail = serde_json::from_value(json!({
        "eventCursor":2,"session":{},"promptQueue":[
            {"id":"app","text":"refresh","attribution":via},
            {"id":"other","text":"refresh","attribution":{"kind":"app","viewId":"two","plugin":"Charts"}}
        ]
    })).unwrap();
    let source = detail.prompt_queue[0].attribution.as_ref();
    let save = |id, source| QueueSave::prepare(id, source, &detail, std::iter::empty());
    assert_eq!(save("app", source), QueueSave::Update(vec![]));
    assert_eq!(save("app", None), QueueSave::SourceChanged);
    assert_eq!(save("other", source), QueueSave::SourceChanged);
    assert_eq!(save("removed", source), QueueSave::SourceChanged);
}
