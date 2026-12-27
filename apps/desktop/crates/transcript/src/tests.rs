use super::*;
use crate::{
    api::{Details, Page},
    model::{Content, Turn},
    rows::{project, worked},
    tool::{Part, Tool},
};
use serde_json::{Value, json};
use std::sync::Arc;

mod activity;

pub(crate) fn assistant(id: &str, sequence: u64) -> Value {
    json!({"role":"assistant","id":id,"text":"","sequence":sequence,"revision":1,
        "isGenerating":true,"hasDetails":false})
}

pub(crate) fn page(items: Vec<Value>, cursor: u64, before: Option<&str>) -> Page {
    serde_json::from_value(json!({"items":items,"eventCursor":cursor,"nextBefore":before})).unwrap()
}

pub(crate) fn patch(message: &str, position: u64, text: &str, offset: u64, length: u64) -> Value {
    json!({"sessionUpdate":"agent_message_patch","chatItemId":"turn","statePosition":position,
        "generation":0,"messageId":message,"text":text,"offset":offset,"totalLength":length,
        "detailResource":{"itemId":"turn","entryKey":format!("message::{message}"),"fields":[]}})
}

fn turn() -> Turn {
    Turn::new(serde_json::from_value(assistant("turn", 1)).unwrap())
}

fn details(entries: Value, before: Option<&str>) -> Details {
    serde_json::from_value(json!({"itemId":"turn","entries":entries,"previousBefore":before}))
        .unwrap()
}

#[test]
fn short_response_has_a_duration_even_without_details() {
    let mut history = History::default();
    history.snapshot(page(vec![
        json!({"id":"u","sequence":0,"role":"user","text":"In bold","isGenerating":false,"hasDetails":false,"revision":1}),
        json!({"id":"a","sequence":1,"role":"assistant","text":"**Desktop ready**","isGenerating":false,"hasDetails":false,
        "startedAt":"2026-12-23T17:38:30.085Z","endedAt":"2026-12-23T17:38:35.874Z","revision":3,
        "textGeneration":0,"textRevision":10,"textPosition":10,"messageId":"m"})
    ],16,None));
    let rows = project(&history, &Disclosure::default());
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].kind, Kind::User);
    assert!(matches!(
        rows[1].kind,
        Kind::Header {
            expandable: false,
            ..
        }
    ));
    assert_eq!(
        worked(
            &rows[1].turn,
            false,
            "2026-12-24T00:00:00Z".parse().unwrap()
        ),
        "Worked for 5s"
    );
    assert_eq!(rows[1].gap, 20.);
    assert_eq!(rows[2].gap, 12.);
    assert_eq!(rows[2].text(), Some("**Desktop ready**"));
    let answer = Some(&rows[2].kind);
    assert_eq!(render::bottom_clearance(answer, false, Some(24.)), 83.);
    assert_eq!(render::bottom_clearance(answer, false, Some(18.)), 77.);
    assert_eq!(render::bottom_clearance(answer, false, None), 59.);
    assert_eq!(render::bottom_clearance(answer, true, Some(24.)), 52.);
    assert_eq!(render::bottom_clearance(answer, true, None), 28.);
    assert_eq!(
        render::bottom_clearance(Some(&rows[0].kind), false, Some(24.)),
        68.
    );
    assert_eq!(
        render::bottom_clearance(Some(&rows[0].kind), false, None),
        44.
    );
    assert_eq!(
        render::bottom_clearance(Some(&rows[0].kind), true, Some(24.)),
        52.
    );
    assert_eq!(render::bottom_clearance(None, false, None), 28.);
}

#[test]
fn live_duration_keeps_ticking_until_the_settled_turn_confirms_its_start() {
    let mut live = History::default();
    let start = "2026-12-23T18:37:54.257Z".parse().unwrap();
    let now = "2026-12-23T18:38:09Z".parse().unwrap();
    live.snapshot_at(page(vec![assistant("a", 1)], 1, None), start);
    let mut running = assistant("a", 1);
    running["revision"] = 2.into();
    running["startedAt"] = "2026-12-23T18:37:57.517Z".into();
    live.snapshot_at(page(vec![running], 2, None), now);
    assert_eq!(worked(&live.turns[0], false, now), "Working for 14s");
    let settled = || {
        page(
            vec![
                json!({"id":"a","sequence":1,"role":"assistant","text":"Done","isGenerating":false,"hasDetails":false,
            "startedAt":"2026-12-23T18:37:57.517Z","endedAt":"2026-12-23T18:38:08.933Z","revision":3}),
                json!({"id":"b","sequence":2,"role":"user","text":"Next","isGenerating":false,"hasDetails":false,"revision":1}),
            ],
            3,
            None,
        )
    };
    live.snapshot_at(settled(), now);
    live.snapshot_at(settled(), now);
    assert_eq!(worked(&live.turns[0], false, now), "Worked for 11s");
    let mut reopened = History::default();
    reopened.snapshot_at(settled(), now);
    assert_eq!(worked(&reopened.turns[0], false, now), "Worked for 11s");
    let rows = project(&reopened, &Disclosure::default());
    assert_eq!(rows.last().unwrap().kind, Kind::User);
    assert_eq!(rows.last().unwrap().gap, 35.);
}

#[test]
fn settlement_without_a_server_start_retains_the_observed_duration() {
    let mut history = History::default();
    let start = "2026-12-23T18:37:54.400Z".parse().unwrap();
    history.snapshot_at(page(vec![assistant("a", 1)], 1, None), start);
    let mut settled = assistant("a", 1);
    settled["isGenerating"] = false.into();
    settled["revision"] = 2.into();
    settled["endedAt"] = "2026-12-23T18:37:59.500Z".into();
    history.snapshot(page(vec![settled], 2, None));
    assert_eq!(worked(&history.turns[0], false, start), "Worked for 5s");
}

#[test]
fn unicode_append_then_final_replacement_is_not_concatenated() {
    let mut t = turn();
    t.live(2, &patch("a", 2, "🦐", 0, 2)).unwrap();
    t.live(3, &patch("a", 2, " café", 2, 7)).unwrap();
    assert_eq!(t.response().unwrap().1.text, "🦐 café");
    let mut final_patch = patch("a", 2, "Done", 0, 4);
    final_patch["generation"] = 1.into();
    final_patch["phase"] = "final".into();
    final_patch["attachments"] =
        json!([{"fileId":"x","kind":"image","mimeType":"image/png","sizeBytes":15,"name":"x.png"}]);
    t.live(4, &final_patch).unwrap();
    assert_eq!(t.response().unwrap().1.text, "Done");
    assert!(!t.live_work());
    assert_eq!(t.item.attachments[0].file_id, "x");
    assert!(t.live(5, &patch("a", 2, "!", 4, 5)).is_err());
    assert_eq!(t.response().unwrap().1.text, "Done");
}

#[test]
fn incomplete_or_out_of_order_text_requires_resync() {
    let mut t = turn();
    t.live(2, &patch("m", 2, "abc", 0, 3)).unwrap();
    assert!(t.live(4, &patch("m", 2, "e", 4, 5)).is_err());
    assert!(t.live(5, &patch("m", 2, "de", 3, 6)).is_err());
    assert_eq!(t.response().unwrap().1.text, "abc");
}

#[test]
fn commentary_and_nested_agent_text_never_displace_the_response() {
    let mut t = turn();
    let mut commentary = patch("a", 1, "Looking", 0, 7);
    commentary["phase"] = "commentary".into();
    t.live(1, &commentary).unwrap();
    assert!(t.response().is_none());
    t.live(2, &patch("b", 2, "Answer", 0, 6)).unwrap();
    let mut child = patch("c", 3, "Child", 0, 5);
    child["parentToolCallId"] = "parent".into();
    t.live(3, &child).unwrap();
    assert_eq!(t.response().unwrap().1.text, "Answer");
    t.live(
        4,
        &json!({"sessionUpdate":"tool_call","toolCallId":"t","status":"pending"}),
    )
    .unwrap();
    assert!(t.response().is_none());
    t.item.is_generating = false;
    assert_eq!(t.response().unwrap().1.text, "Answer");
}

#[test]
fn older_detail_page_merges_parent_and_does_not_overwrite_newer_stream() {
    let mut t = turn();
    t.live(5, &patch("a", 4, "Full", 0, 4)).unwrap();
    t.details(details(json!([
        {"key":"tool:parent","position":1,"revision":2,"payload":{"sessionUpdate":"tool_call","toolCallId":"parent","kind":"agent"}},
        {"key":"message::a","position":4,"revision":4,"payload":patch("a",4,"Fu",0,2)}
    ]),Some("previous"))).unwrap();
    assert_eq!(t.earlier.as_deref(), Some("previous"));
    t.details(details(json!([{"key":"tool:parent","position":1,"revision":2,"payload":{"sessionUpdate":"tool_call","toolCallId":"parent","kind":"agent","rawOutput":"Output"}}]),None)).unwrap();
    assert_eq!(t.blocks.len(), 2);
    assert_eq!(t.response().unwrap().1.text, "Full");
    let Content::Tool(tool) = &t.blocks.first_key_value().unwrap().1.content else {
        panic!()
    };
    assert!(matches!(&tool.parts[0],Part::Code(output) if output.text=="Output"));
    assert!(t.earlier.is_none());
}

#[test]
fn an_old_body_request_cannot_replace_a_later_tool_snapshot() {
    let mut t = turn();
    let key = (1, "tool:read".to_owned());
    let mut payload = json!({"sessionUpdate":"tool_call","statePosition":1,"toolCallId":"read","title":"Reading","status":"pending"});
    t.live(1, &payload).unwrap();
    let slow = Tool::new(&payload);
    payload["status"] = "completed".into();
    payload["title"] = "Read file".into();
    t.live(3, &payload).unwrap();
    t.install_tool(&key, 1, Arc::new(slow));
    let Content::Tool(tool) = &t.blocks[&key].content else {
        panic!()
    };
    assert_eq!(tool.title, "Read file");
    assert!(tool.settled());
}

#[test]
fn prepending_overlapping_pages_then_refreshing_preserves_older_turns() {
    let mut h = History::default();
    h.snapshot(page(vec![assistant("c", 3)], 30, Some("3")));
    h.prepend(page(
        vec![assistant("b", 2), assistant("c", 3)],
        34,
        Some("2"),
    ));
    h.snapshot(page(
        vec![assistant("c", 3), assistant("d", 4)],
        35,
        Some("3"),
    ));
    assert_eq!(h.before.as_deref(), Some("2"));
    assert_eq!(
        h.turns.iter().map(|t| t.item.sequence).collect::<Vec<_>>(),
        [2, 3, 4]
    );
    h.snapshot(page(vec![], 36, None));
    assert!(h.turns.is_empty() && h.before.is_none());
}

#[test]
fn plan_sections_and_nested_tools_expand_independently() {
    let mut t = turn();
    t.item.is_generating = false;
    t.item.plan_document = Some("Plan".into());
    t.details(details(json!([
        {"key":"tool:p","position":1,"revision":1,"payload":{"sessionUpdate":"tool_call","toolCallId":"p","title":"Planning"}},
        {"key":"plan","position":2,"revision":2,"payload":{"sessionUpdate":"plan_document"}},
        {"key":"tool:a","position":3,"revision":3,"payload":{"sessionUpdate":"tool_call","toolCallId":"a","title":"Agent"}},
        {"key":"tool:b","position":4,"revision":4,"payload":{"sessionUpdate":"tool_call","toolCallId":"b","title":"Nested","parentToolCallId":"a"}},
        {"key":"message::m","position":5,"revision":5,"payload":patch("m",5,"Done",0,4)}
    ]),None)).unwrap();
    let h = History {
        turns: vec![Arc::new(t)],
        ..Default::default()
    };
    let mut disclosure = Disclosure::default();
    let closed = project(&h, &disclosure);
    assert_eq!(closed.len(), 4);
    disclosure
        .sections
        .insert("turn:implementation".into(), true);
    disclosure.tools.insert("turn:entry:tool:a".into());
    let expanded = project(&h, &disclosure);
    assert_eq!(
        expanded.iter().filter_map(Row::text).collect::<Vec<_>>(),
        ["Plan", "Agent", "Nested", "Done"]
    );
    assert_eq!(expanded[4].depth, 1);
    let old = rows::timeline(&h, &Disclosure::default());
    let new = rows::timeline(&h, &disclosure);
    assert_eq!(common_ends(&old, &new), (3, 1));
}

#[test]
fn tool_details_include_sources_diffs_and_command_output() {
    let t = Tool::new(
        &json!({"kind":"execute","rawInput":{"command":"echo ok"},"rawOutput":"ok","exitCode":0,
        "content":[{"type":"content","content":{"type":"text","text":"ok"}},
        {"type":"content","content":{"type":"resource_link","title":"Docs","uri":"https://example.com/docs"}},
        {"type":"diff","path":"file.rs","oldText":"one\ntwo\n","newText":"one\nthree\nfour\n"}]}),
    );
    assert_eq!(t.parts.len(), 5);
    assert!(matches!(&t.parts[0],Part::Code(output) if output.text=="echo ok"));
    assert!(
        matches!(&t.parts[2],Part::Source{label,uri} if label=="Docs" && uri.ends_with("/docs"))
    );
    assert!(matches!(&t.parts[3],Part::File(path) if path=="file.rs"));
    assert!(
        matches!(&t.parts[4],Part::Edit(edit) if edit.output.text.contains("-two\n+three\n+four"))
    );
    assert_eq!((t.added, t.removed), (2, 1));
}
#[test]
fn history_inserts_setup_and_restore_logs_at_their_message_anchors() {
    let mut h = History::default();
    let snapshot:Page=serde_json::from_value(json!({
        "eventCursor":4,
        "items":[{"id":"u","messageId":"m","role":"user","sequence":0,"text":"hi","revision":1,"isGenerating":false,"hasDetails":false}],
        "setupActivities":[
            {"id":"initial","kind":"worktree.setup","state":"completed","createdAt":"2026-12-23T00:00:00Z"},
            {"id":"restore","kind":"sandbox.restore","state":"completed","createdAt":"2026-12-23T00:01:00Z","afterItemId":"m","lines":["a","b"]}
        ]
    })).unwrap();
    h.snapshot(snapshot);
    let lines = rows::timeline(&h, &Disclosure::default());
    assert_eq!(
        lines.iter().map(Line::id).collect::<Vec<_>>(),
        ["initial", "u:user", "restore"]
    );
    let Line::Setup(restore) = &lines[2] else {
        panic!()
    };
    assert_eq!(restore.logs.as_ref().unwrap().text, "a\nb");
}

#[test]
fn consecutive_tool_calls_have_a_single_disclosure_and_keep_their_output() {
    let mut t = turn();
    for (n, kind) in [(1, "read"), (2, "execute")] {
        t.live(n,&json!({"sessionUpdate":"tool_call","kind":kind,"toolCallId":kind,"title":kind,"status":"completed","rawOutput":"ok"})).unwrap();
    }
    let h = History {
        turns: vec![Arc::new(t)],
        ..Default::default()
    };
    let mut disclosure = Disclosure::default();
    let rows = project(&h, &disclosure);
    assert_eq!(rows[1].text(), Some("Read a file and ran a command"));
    disclosure.tools.insert(rows[1].id.clone());
    let rows = project(&h, &disclosure);
    assert_eq!(rows[2].tool().unwrap().kind, "read");
    assert!(!rows[3].tool().unwrap().parts.is_empty());
}

#[test]
fn assistant_files_follow_their_markdown_positions_and_unused_files_appear_once() {
    let mut item = assistant("a", 1);
    item["isGenerating"] = false.into();
    item["text"] = "Before 🦐\n\n![shot](https://attachments.codevisor.invalid/a)\n\nAfter\n\n[report](https://attachments.codevisor.invalid/b?name=report.pdf)".into();
    item["attachments"] = json!([
        {"fileId":"a","kind":"image","mimeType":"image/png","sizeBytes":15,"name":"x.png"},
        {"fileId":"b","kind":"file","mimeType":"application/pdf","sizeBytes":20,"name":"report.pdf"},
        {"fileId":"c","kind":"file","mimeType":"text/plain","sizeBytes":5,"name":"notes.txt"},
        {"fileId":"c","kind":"file","mimeType":"text/plain","sizeBytes":5,"name":"notes.txt"}
    ]);
    let mut history = History::default();
    history.snapshot(page(vec![item], 0, None));
    let rows = project(&history, &Disclosure::default());
    let gaps = rows
        .iter()
        .filter(|row| row.text().is_some())
        .map(|row| row.gap)
        .collect::<Vec<_>>();
    assert_eq!(gaps, [12., 10., 8., 10.]);
    assert_eq!(
        rows.iter().filter_map(Row::text).collect::<Vec<_>>(),
        [
            "Before 🦐",
            "x.png",
            "After\n\n[report](https://attachments.codevisor.invalid/b?name=report.pdf)",
            "notes.txt"
        ]
    );
}

#[test]
fn generated_images_without_kind_survive_the_final_message_patch() {
    let mut t = turn();
    t.live(1,&json!({"sessionUpdate":"tool_call_update","kind":"image_generation","toolCallId":"gen",
        "status":"completed","rawOutput":{"attachment":{"fileId":"art","name":"art.png","sizeBytes":15,"mimeType":"image/png"}}})).unwrap();
    let mut reply = patch("m", 2, "Done", 0, 4);
    reply["attachments"] = json!([]);
    t.live(2, &reply).unwrap();
    assert_eq!(t.item.attachments[0].file_id, "art");
}

#[test]
fn child_image_generation_stays_inside_the_tool_disclosure() {
    let mut t = turn();
    t.live(1, &json!({"sessionUpdate":"tool_call_update","kind":"image_generation","toolCallId":"gen",
        "parentToolCallId":"agent","status":"completed","rawOutput":{"attachment":{"fileId":"art","name":"art.png","mimeType":"image/png"}}})).unwrap();
    assert!(t.item.attachments.is_empty());
    let Content::Tool(tool) = &t.blocks.values().next().unwrap().content else {
        panic!("expected tool")
    };
    assert!(matches!(tool.parts.as_slice(), [Part::Attachment(image)] if image.file_id == "art"));
}

#[test]
fn shell_argv_and_typed_content_replace_wrapper_and_raw_output() {
    let tool = Tool::new(
        &json!({"kind":"execute","rawInput":{"command":["/bin/zsh","-lc","echo ok"]},
        "rawOutput":{"stdout":"raw wrapper"},"content":[{"type":"content","content":{"type":"text","text":"ok"}}]}),
    );
    let outputs = tool
        .parts
        .iter()
        .filter_map(|part| match part {
            Part::Code(code) => Some(code.text.as_ref()),
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(outputs, ["echo ok", "ok"]);
}

#[test]
fn persisted_tool_images_use_the_saved_file_instead_of_empty_base64() {
    let file = json!({"fileId":"tool-image-a","name":"shot.png","mimeType":"image/png","sizeBytes":12,"kind":"image"});
    let tool = Tool::new(&json!({"kind":"other","toolImages":[file,file],
        "content":[{"type":"content","content":{"type":"image","data":"","mimeType":"image/png","attachment":file}},
                   {"type":"content","content":{"type":"text","text":"Page loaded"}}]}));
    assert!(
        matches!(tool.parts.as_slice(),[Part::Attachment(image),Part::Code(output)]
        if image.file_id=="tool-image-a" && output.text=="Page loaded")
    );
}

#[test]
fn integration_workflows_present_unique_files_and_clean_results() {
    let tool = Tool::new(
        &json!({"title":"mcp__codevisor__execute","kind":"other","status":"completed",
        "rawInput":{"description":"Inspect the page","code":"async () => 42"},
        "rawOutput":{"content":[{"text":r#"{"result":{"value":"ready","artifacts":[{"fileId":"f1"}]},"logs":[]}"#}]},
        "_meta":{"codevisorExecution":{"state":"completed","calls":[{"files":[
            {"fileId":"f1","name":"shot.png","mimeType":"image/png"},
            {"fileId":"f1","name":"shot.png"},
            {"fileId":"f2","name":"clip.mp4","mimeType":"video/mp4"},
            {"name":"invalid"}]}]}}}),
    );
    assert_eq!(tool.title, "Inspect the page");
    assert!(
        matches!(tool.parts.as_slice(),[Part::Attachment(a),Part::Attachment(b),Part::Code(output)]
        if a.name=="shot.png" && b.name=="clip.mp4" && output.text=="ready")
    );
}
