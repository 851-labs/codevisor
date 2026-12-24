use super::{History, Key, Turn};
use crate::{
    api::Details,
    segments::Segment,
    tests::{assistant, page, patch},
    tool::{Part, Tool},
};
use serde_json::{Value, json};
use std::sync::Arc;

fn answer(revision: u64, text_revision: u64, text: &str) -> Value {
    let mut item = assistant("turn", 3);
    item["sessionId"] = "chat".into();
    item["revision"] = revision.into();
    item["hasDetails"] = true.into();
    item["messageId"] = "answer".into();
    item["text"] = text.into();
    item["textGeneration"] = 0.into();
    item["textPosition"] = 9.into();
    item["textRevision"] = text_revision.into();
    item["textResource"] = json!({
        "itemId":"turn","entryKey":"message::answer","fields":[{
            "name":"text","revision":text_revision,"encoding":"text",
            "sizeBytes":text.encode_utf16().count() * 2,"generation":0
        }]
    });
    item
}

fn refresh(history: &mut History, item: Value, cursor: u64) {
    history.snapshot_at(
        page(vec![item], cursor, None),
        "2026-01-01T00:00:00Z".parse().unwrap(),
    );
}

fn read() -> Value {
    json!({
        "key":"tool:read","position":4,"revision":6,
        "payload":{
            "sessionUpdate":"tool_call","toolCallId":"read","title":"Read",
            "kind":"read","status":"completed","statePosition":4,"stateRevision":6,
            "detailResource":{"itemId":"turn","entryKey":"tool:read","fields":[
                {"name":"rawOutput","revision":6,"encoding":"text","sizeBytes":20000,"pageCount":3}
            ]}
        }
    })
}

fn key() -> Key {
    (4, "tool:read".into())
}

fn details(revision: u64, entries: Value, before: Option<&str>) -> Details {
    serde_json::from_value(json!({
        "itemId":"turn","revision":revision,"entries":entries,"previousBefore":before
    }))
    .unwrap()
}

fn loaded_read(mut body: Value) -> Arc<Tool> {
    body.as_object_mut().unwrap().remove("detailResource");
    body["rawOutput"] = "x".repeat(20000).into();
    Arc::new(Tool::new(&body))
}

fn hydrated(before: Option<&str>) -> History {
    let mut history = History::default();
    refresh(&mut history, answer(5, 9, "A🦐"), 9);
    let turn = history.turn_mut("turn").unwrap();
    turn.details(details(5, json!([read()]), before)).unwrap();
    turn.install_tool(&key(), 6, loaded_read(read()["payload"].take()));
    history
}

fn assert_loaded(turn: &Turn) {
    let tool = turn.tool("read").unwrap();
    assert!(tool.deferred.is_none());
    assert!(matches!(tool.parts.last(), Some(Part::Code(output)) if output.text.len() == 20000));
}

#[test]
fn growing_and_completed_pages_keep_loaded_work_and_replace_the_answer() {
    let mut history = hydrated(Some("older"));
    let original = history.turns[0].clone();
    assert_eq!(original.segments(), &[Segment::Markdown(0..5)]);
    refresh(&mut history, answer(6, 10, "A🦐!"), 10);
    let turn = history.turn_mut("turn").unwrap();
    assert_loaded(turn);
    assert_eq!(turn.earlier.as_deref(), Some("older"));
    assert_eq!(turn.response().unwrap().1.text, "A🦐!");
    assert_eq!(turn.segments(), &[Segment::Markdown(0..6)]);
    assert_eq!(original.response().unwrap().1.text, "A🦐");
    assert!(turn.live(11, &patch("answer", 9, "?", 3, 4)).is_err());
    turn.live(11, &patch("answer", 9, "?", 4, 5)).unwrap();
    let mut done = answer(8, 11, "A🦐!?");
    done["isGenerating"] = false.into();
    done["stopReason"] = "end_turn".into();
    done["endedAt"] = "2026-01-01T00:00:05Z".into();
    refresh(&mut history, done, 12);
    let turn = &history.turns[0];
    assert_loaded(turn);
    assert_eq!(turn.earlier.as_deref(), Some("older"));
    assert!(!turn.item.is_generating && !turn.thinking);
    assert_eq!(turn.item.stop_reason.as_deref(), Some("end_turn"));
    assert_eq!(turn.response().unwrap().1.text, "A🦐!?");
}

#[test]
fn refreshing_active_work_preserves_plan_and_nested_history_without_thinking_events() {
    let mut history = History::default();
    let mut item = answer(5, 9, "A🦐");
    item["planDocument"] = "Plan".into();
    refresh(&mut history, item.clone(), 9);
    let mut note = patch("note", 2, "Looking", 0, 7);
    note["phase"] = "commentary".into();
    let mut child = patch("child", 7, "Hi", 0, 2);
    child["parentToolCallId"] = "read".into();
    child["detailResource"]["entryKey"] = "message:read:child".into();
    let turn = history.turn_mut("turn").unwrap();
    turn.details(details(
        5,
        json!([
            {"key":"message::note","position":2,"revision":2,"payload":note},
            {"key":"plan","position":3,"revision":3,"payload":{"sessionUpdate":"plan_document"}},
            read(),
            {"key":"message:read:child","position":7,"revision":7,"payload":child}
        ]),
        None,
    ))
    .unwrap();
    turn.live(
        10,
        &json!({"sessionUpdate":"agent_thought_chunk","parentToolCallId":"read","text":"Thinking"}),
    )
    .unwrap();
    item["revision"] = 6.into();
    refresh(&mut history, item, 10);
    let turn = &history.turns[0];
    assert_eq!(turn.plan_at, Some(3));
    assert!(turn.earlier.is_none());
    assert!(turn.has_children(turn.tool("read").unwrap()));
    assert!(turn.thinking_agents.is_empty());
    assert!(turn.blocks.contains_key(&(2, "message::note".into())));
    assert_eq!(turn.response().unwrap().1.text, "A🦐");
}

#[test]
fn a_gap_requires_fresh_entries_before_reusing_their_loaded_bodies() {
    let mut history = hydrated(None);
    refresh(&mut history, answer(7, 11, "A🦐!"), 11);
    let turn = history.turn_mut("turn").unwrap();
    assert!(turn.tool("read").is_none());
    assert_eq!(turn.earlier.as_deref(), Some("latest"));
    turn.details(details(7, json!([read()]), None)).unwrap();
    assert_loaded(turn);
    assert!(turn.earlier.is_none());
    assert_eq!(turn.response().unwrap().1.text, "A🦐!");
}

#[test]
fn late_details_fill_in_work_without_reverting_the_streamed_final_generation() {
    let mut history = History::default();
    refresh(&mut history, answer(5, 9, "A🦐"), 9);
    let turn = history.turn_mut("turn").unwrap();
    let mut finalized = patch("answer", 9, "Done", 0, 4);
    finalized["generation"] = 1.into();
    finalized["phase"] = "final".into();
    finalized["isFinalized"] = true.into();
    turn.live(10, &finalized).unwrap();
    let original = json!({"key":"message::answer","position":9,"revision":9,
        "payload":patch("answer",9,"A🦐",0,3)});
    turn.details(details(5, json!([read(), original]), None))
        .unwrap();
    let mut done = answer(7, 10, "Done");
    done["textGeneration"] = 1.into();
    done["textResource"]["fields"][0]["generation"] = 1.into();
    done["phase"] = "final".into();
    done["isGenerating"] = false.into();
    refresh(&mut history, done, 11);
    let turn = &history.turns[0];
    assert!(turn.tool("read").is_some());
    assert!(turn.earlier.is_none());
    let text = turn.response().unwrap().1;
    assert_eq!(text.text, "Done");
    assert_eq!(text.phase, "final");
    assert!(!turn.has_prefix(&patch("answer", 9, "!", 4, 5)));
}

#[test]
fn an_unseen_rewrite_can_remove_commentary_without_changing_the_item_revision() {
    let mut history = History::default();
    refresh(&mut history, answer(5, 9, "A🦐"), 9);
    let turn = history.turn_mut("turn").unwrap();
    let mut note = patch("note", 2, "Private", 0, 7);
    note["phase"] = "commentary".into();
    let entry = json!({"key":"message::note","position":2,"revision":2,"payload":note});
    turn.details(details(5, json!([read(), entry]), None))
        .unwrap();
    refresh(&mut history, answer(5, 9, "A🦐"), 10);
    let turn = &history.turns[0];
    assert!(turn.tool("read").is_some());
    assert!(!turn.blocks.contains_key(&(2, "message::note".into())));
    assert_eq!(turn.earlier.as_deref(), Some("latest"));
}

#[test]
fn a_live_body_can_be_confirmed_on_an_older_detail_page_after_completion() {
    let mut history = History::default();
    let mut item = assistant("turn", 3);
    item["sessionId"] = "chat".into();
    refresh(&mut history, item, 3);
    let turn = history.turn_mut("turn").unwrap();
    let mut event = read()["payload"].take();
    event["chatItemId"] = "turn".into();
    event["rawInput"] = json!({"query":"needle"});
    turn.live(6, &event).unwrap();
    turn.install_tool(&key(), 6, loaded_read(event));
    let mut done = answer(8, 9, "Done");
    done["isGenerating"] = false.into();
    refresh(&mut history, done, 10);
    let turn = history.turn_mut("turn").unwrap();
    let child = json!({
        "key":"tool:child","position":7,"revision":7,"payload":{
            "sessionUpdate":"tool_call","toolCallId":"child","parentToolCallId":"read","status":"completed"
        }
    });
    turn.details(details(8, json!([read(), child]), Some("older")))
        .unwrap();
    assert!(turn.tool("read").unwrap().deferred.is_some());
    let mut full = read();
    full["payload"]["rawInput"] = json!({"query":"needle"});
    turn.details(details(8, json!([full]), None)).unwrap();
    assert_loaded(turn);
    assert!(turn.tool("read").unwrap().has_input);
    assert!(turn.has_children(turn.tool("read").unwrap()));
    assert_eq!(turn.response().unwrap().1.text, "Done");
}

#[test]
fn older_details_and_late_bodies_cannot_overwrite_authoritative_inline_output() {
    let mut history = hydrated(None);
    refresh(&mut history, answer(9, 14, "Recovered"), 15);
    let turn = history.turn_mut("turn").unwrap();
    turn.details(details(5, json!([read()]), None)).unwrap();
    assert_eq!(turn.earlier.as_deref(), Some("latest"));
    assert!(turn.tool("read").is_none());
    let mut entry = read();
    entry["payload"]["detailResource"] = Value::Null;
    entry["payload"]["rawOutput"] = "Fresh".into();
    turn.details(details(9, json!([entry]), None)).unwrap();
    turn.install_tool(&key(), 6, loaded_read(read()["payload"].take()));
    let tool = turn.tool("read").unwrap();
    assert!(matches!(tool.parts.as_slice(), [Part::Code(output)] if output.text == "Fresh"));
}

#[test]
fn changed_tool_snapshots_cannot_recover_old_output() {
    for change in ["revision", "resource", "parent", "input", "status"] {
        let mut history = hydrated(None);
        refresh(&mut history, answer(9, 14, "Recovered"), 15);
        let mut entry = read();
        match change {
            "revision" => {
                entry["revision"] = 11.into();
                entry["payload"]["stateRevision"] = 11.into();
            }
            "resource" => entry["payload"]["detailResource"]["fields"][0]["revision"] = 4.into(),
            "parent" => entry["payload"]["parentToolCallId"] = "agent".into(),
            "input" => entry["payload"]["rawInput"] = "different".into(),
            _ => entry["payload"]["status"] = "failed".into(),
        }
        let turn = history.turn_mut("turn").unwrap();
        turn.details(details(9, json!([entry]), None)).unwrap();
        assert!(turn.tool("read").unwrap().deferred.is_some(), "{change}");
    }
}

#[test]
fn losing_detail_access_or_turn_identity_discards_loaded_work() {
    for change in [
        "sessionId",
        "sequence",
        "origin",
        "compaction",
        "hasDetails",
    ] {
        let mut history = hydrated(None);
        let mut item = answer(5, 9, "A🦐");
        item[change] = match change {
            "sessionId" => "other".into(),
            "sequence" => 4.into(),
            "origin" => "event".into(),
            "compaction" => "completed".into(),
            _ => false.into(),
        };
        refresh(&mut history, item, 9);
        let turn = &history.turns[0];
        assert!(turn.tool("read").is_none(), "{change}");
        if matches!(change, "hasDetails" | "compaction") {
            assert!(turn.earlier.is_none());
        }
        refresh(&mut history, answer(6, 10, "Next"), 10);
        let turn = history.turn_mut("turn").unwrap();
        turn.details(details(6, json!([read()]), None)).unwrap();
        assert!(turn.tool("read").unwrap().deferred.is_some(), "{change}");
    }
}

#[test]
fn deleting_an_answer_at_the_same_item_revision_clears_the_settled_response() {
    let mut history = hydrated(None);
    let mut item = answer(6, 9, "A🦐");
    item["isGenerating"] = false.into();
    refresh(&mut history, item, 10);
    assert_eq!(history.turns[0].response().unwrap().1.text, "A🦐");
    let mut cleared = assistant("turn", 3);
    cleared["sessionId"] = "chat".into();
    cleared["hasDetails"] = true.into();
    cleared["revision"] = 6.into();
    cleared["isGenerating"] = false.into();
    refresh(&mut history, cleared, 11);
    let turn = &history.turns[0];
    assert!(turn.response().is_none());
    assert!(turn.segments().is_empty());
}
