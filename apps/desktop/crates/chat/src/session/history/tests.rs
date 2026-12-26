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
fn immediate_recall_in_a_started_chat_keeps_the_current_prompt_across_its_echo() {
    let mut history = History::default();
    let settled = page(
        json!([{"role":"user","text":"earlier"},{"role":"assistant","text":"OK"}]),
        None,
    );
    history.update(&settled, Some(("local", "latest")));
    assert_eq!(history.step("", true), Some("latest"));
    let echo = page(
        json!([
            {"role":"user","text":"earlier"},{"role":"assistant","text":"OK"},
            {"role":"user","text":"latest","messageId":"local"}
        ]),
        None,
    );
    assert!(!history.update(&echo, None));
    assert_eq!(history.step("latest", true), Some("earlier"));
    assert_eq!(history.step("earlier", false), Some("latest"));
    assert_eq!(history.step("latest", false), Some(""));
}

#[test]
fn recall_follows_the_same_message_when_the_next_queued_turn_starts() {
    let mut history = History::default();
    let prior = page(
        json!([
            {"role":"user","text":"gamma","messageId":"g"},
            {"role":"user","text":"delta","messageId":"d"},
            {"role":"user","text":"echo","messageId":"e"}
        ]),
        Some("5"),
    );
    history.update(&prior, None);
    assert_eq!(history.step("", true), Some("echo"));
    let next = page(
        json!([
            {"role":"user","text":"delta","messageId":"d"},
            {"role":"user","text":"echo","messageId":"E"},
            {"role":"user","text":"foxtrot","messageId":"f"},
            {"role":"user","text":"echo","messageId":"again"}
        ]),
        Some("7"),
    );
    history.update(&next, None);
    assert_eq!(history.step("echo", true), Some("delta"));
    assert_eq!(history.step("delta", false), Some("echo"));
    assert_eq!(history.step("echo", false), Some("foxtrot"));
}

#[test]
fn distinct_runner_ids_and_unrelated_sessions_cannot_inherit_the_cursor() {
    let mut history = History::default();
    let mut detail = page(
        json!([
            {"role":"user","text":"earlier","messageId":"before"},
            {"role":"user","text":"same","messageId":"ID"}
        ]),
        None,
    );
    detail.runner = true;
    history.update(&detail, None);
    assert_eq!(history.step("", true), Some("same"));
    let mut fresh = page(
        json!([
            {"role":"user","text":"earlier","messageId":"before"},
            {"role":"user","text":"same","messageId":"id"}
        ]),
        None,
    );
    fresh.runner = true;
    history.update(&fresh, None);
    assert_eq!(history.step("same", true), None);
    assert_eq!(history.step("", true), Some("same"));
    fresh.session.id = "different".into();
    history.update(&fresh, None);
    assert_eq!(history.step("same", true), None);
}

#[test]
fn recall_keeps_the_highlight_on_legacy_prompts_without_an_id() {
    let mut history = History::default();
    let first = page(
        json!([
            {"role":"user","text":"1"},{"role":"user","text":"2"},{"role":"user","text":"3"}
        ]),
        None,
    );
    history.update(&first, None);
    assert_eq!(history.step("", true), Some("3"));
    history.update(
        &page(
            json!([
                {"role":"user","text":"2"},{"role":"user","text":"3"}
            ]),
            Some("5"),
        ),
        None,
    );
    assert_eq!(history.step("3", true), Some("2"));
}

#[test]
fn recall_follows_the_selected_prompt_when_an_echo_advances_the_detail_window() {
    let mut history = History::default();
    let settled = page(
        json!([
            {"role":"user","text":"earliest"},
            {"role":"user","text":"earlier"}
        ]),
        Some("11"),
    );
    history.update(&settled, Some(("local", "latest")));
    assert_eq!(history.step("", true), Some("latest"));
    let echoed = page(
        json!([
            {"role":"user","text":"earlier"},
            {"role":"user","text":"latest","messageId":"local"}
        ]),
        Some("13"),
    );
    history.update(&echoed, None);
    assert_eq!(history.step("latest", true), Some("earlier"));
    assert_eq!(history.before("earlier"), Some("13"));
}

#[test]
fn an_optimistic_turn_is_removed_on_failure_and_adjacent_identical_prompts_collapse() {
    let mut history = History::default();
    let settled = page(json!([{"role":"user","text":"first"}]), None);
    history.update(&settled, Some(("local", " latest ")));
    assert_eq!(history.step("", true), Some("latest"));
    assert!(history.update(&settled, None));
    assert!(!history.update(&settled, Some(("local", " first "))));
    assert_eq!(history.step("", true), Some("first"));
    assert_eq!(history.step("first", true), None);
}

#[test]
fn recall_transfers_the_opening_to_the_echo_without_moving_the_cursor() {
    let mut history = History::default();
    let blank = page(json!([]), None);
    history.update(&blank, Some(("local", "  first  ")));
    assert_eq!(history.step("", true), Some("first"));
    let echo = page(
        json!([{"role": "user", "text":"first","messageId":"local"}]),
        None,
    );
    assert!(!history.update(&echo, None));
    assert_eq!(history.step("first", true), None);
    assert_eq!(history.step("first", false), Some(""));
    assert_eq!(history.step("", true), Some("first"));
}

#[test]
fn recall_drops_a_failed_opening_and_keeps_earlier_history_reachable() {
    let mut history = History::default();
    let blank = page(json!([]), None);
    history.update(&blank, Some(("local", "first")));
    assert!(history.update(&blank, None));
    assert_eq!(history.step("", true), None);
    history.update(&blank, Some(("local", "   ")));
    assert_eq!(history.step("", true), None);
    history.update(&page(json!([]), Some("10")), Some(("local", "later")));
    assert_eq!(history.step("", true), Some("later"));
    assert_eq!(history.before("later"), Some("10"));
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
