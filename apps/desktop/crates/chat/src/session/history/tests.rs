use super::*;
use serde_json::{Value, json};

fn page(items: Value, before: Option<&str>) -> Detail {
    serde_json::from_value(json!({
        "session": {"id": "chat"}, "eventCursor": 5, "promptQueue": [],
        "items": items, "nextBefore": before
    }))
    .unwrap()
}

#[test]
fn recall_transfers_the_opening_to_the_echo_without_moving_the_cursor() {
    let mut history = History::default();
    let blank = page(json!([]), None);
    history.update(&blank, Some("  first  "));
    assert_eq!(history.step("", true), Some("first"));
    let echo = page(json!([{"role": "user", "text":"first"}]), None);
    assert!(!history.update(&echo, Some("later")));
    assert_eq!(history.step("first", true), None);
    assert_eq!(history.step("first", false), Some(""));
    assert_eq!(history.step("", true), Some("first"));
}

#[test]
fn recall_drops_a_failed_opening_and_never_inserts_one_into_existing_history() {
    let mut history = History::default();
    let blank = page(json!([]), None);
    history.update(&blank, Some("first"));
    assert!(history.update(&blank, None));
    assert_eq!(history.step("", true), None);
    history.update(&blank, Some("   "));
    assert_eq!(history.step("", true), None);
    history.update(&page(json!([]), Some("10")), Some("later"));
    assert_eq!(history.step("", true), None);
    assert_eq!(history.before(""), Some("10"));
    let active = page(json!([{"role":"assistant","isGenerating":true}]), None);
    history.update(&active, Some("queued"));
    assert_eq!(history.step("", true), None);
}

fn detail(body: Value) -> Detail {
    serde_json::from_value(body).unwrap()
}

#[test]
fn prompt_recall_skips_unloaded_text_and_stops_after_editing() {
    let chat = detail(
        json!({"eventCursor":29,"session":{},"promptQueue":[],"items":[
            {"role":"user","text":"  first  "},{"role":"assistant","text":"reply"},
            {"role":"user","text":"first"},{"role":"user","text":"partial","textResource":{"fields":[{"sizeBytes":200}]}},
            {"role":"user","text":"last"},
            {"role":"user","text":"event","origin":"event"},
            {"role":"user","text":"forked","origin":"fork"},
            {"role":"user","text":"app action","attribution":{"kind":"app","viewId":"view","plugin":"Tools"}},
            {"role":"assistant","text":"","isGenerating":true}
        ]}),
    );
    assert!(chat.running());
    let mut history = History::default();
    history.update(&chat, None);
    assert_eq!(history.step("", true), Some("last"));
    assert_eq!(history.step("last", true), Some("first"));
    assert_eq!(history.step("first", true), None);
    assert_eq!(history.step("first", false), Some("last"));
    assert_eq!(history.step("last", false), Some(""));
    assert_eq!(history.step("new draft", true), None);
    history.step("", true);
    assert_eq!(history.step("changed", false), None);
}

#[test]
fn recall_keeps_the_visible_prompt_when_only_the_page_cursor_changes() {
    let mut history = History::default();
    let page = |cursor: &str| {
        detail(json!({
            "session":{"id":"chat"}, "eventCursor":42, "promptQueue":[], "nextBefore":cursor,
            "items":[{"role":"user","text":"first"},{"role":"user","text":"second"}]
        }))
    };
    history.update(&page("4"), None);
    assert_eq!(history.step("", true), Some("second"));
    history.update(&page("5"), None);
    assert_eq!(history.step("second", true), Some("first"));
    assert_eq!(history.before("first"), Some("5"));
    assert_eq!(history.step("first", false), Some("second"));
}

#[test]
fn recall_keeps_position_across_page_boundaries_and_refreshes() {
    let chat = detail(
        json!({"eventCursor":7,"session":{"id":"chat"},"promptQueue":[],"nextBefore":"4",
        "items":[{"role":"user","text":"second"},{"sessionId":"other","role":"user","text":"elsewhere"}]}),
    );
    let mut history = History::default();
    assert!(history.update(&chat, None));
    assert_eq!(history.step("", true), Some("second"));
    assert_eq!(history.before("edited"), None);
    assert_eq!(history.before("second"), Some("4"));
    history.prepend(
        serde_json::from_value(json!({"items":[
            {"role":"user","text":"first"}, {"role":"user","text":"event","origin":"event"},
            {"role":"user","text":"marker","origin":"fork"}, {"sessionId":"other","role":"user","text":"elsewhere"},
            {"role":"user","text":"second"}
        ]}))
        .unwrap(),
    );
    assert!(!history.update(&chat, None));
    assert_eq!(history.step("second", true), Some("first"));
    assert_eq!(history.before("first"), None);
    assert_eq!(history.step("first", false), Some("second"));
}

#[test]
fn recall_accepts_fully_inline_resources_measured_in_utf16_bytes() {
    let chat = detail(
        json!({"eventCursor":2,"session":{},"promptQueue":[],"items":[
            {"role":"user","text":"a🚀","textResource":{"fields":[{"name":"text","sizeBytes":6}]}},
            {"role":"user","text":"a🚀b","textResource":{"fields":[{"name":"text","sizeBytes":10}]}}
        ]}),
    );
    let mut history = History::default();
    history.update(&chat, None);
    assert_eq!(history.step("", true), Some("a🚀"));
}

#[test]
fn app_echoes_cannot_acknowledge_a_typed_prompt_with_the_same_text_or_id() {
    let via = json!({"kind":"app","viewId":"view","plugin":"Tools"});
    let chat = detail(json!({"eventCursor":2,"session":{},"promptQueue":[
        {"id":"queued","text":"Run it","attribution":via}
    ],"items":[
        {"messageId":"external","role":"user","text":"Plugin insert","attribution":via},
        {"messageId":"stored","role":"user","text":"Run it","attribution":via},
        {"messageId":"typed","role":"user","text":"Run it"}
    ]}));
    assert!(!chat.received("queued"));
    assert!(!chat.received("stored"));
    assert!(chat.received("typed"));
    let mut history = History::default();
    history.update(&chat, None);
    assert_eq!(history.step("", true), Some("Run it"));
    assert_eq!(history.step("Run it", true), None);
}
