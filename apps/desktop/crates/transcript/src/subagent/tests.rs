use super::*;
use crate::{
    feed::Request,
    model::{Content, History, Turn},
    rows::{self, Disclosure, Kind, Line},
    tests::{assistant, page, patch},
};
use serde_json::{Value, json};
use std::sync::Arc;

fn agent(call: &str) -> OpenSubagent {
    OpenSubagent {
        tool_call_id: call.into(),
        task_id: None,
        title: "Agent".into(),
        new_tab: false,
    }
}

fn turn(id: &str, sequence: u64, live: bool) -> Turn {
    let mut item = assistant(id, sequence);
    item["isGenerating"] = live.into();
    item["startedAt"] = "2026-01-01T00:00:00Z".into();
    if !live {
        item["endedAt"] = "2026-01-01T00:00:01Z".into();
    }
    Turn::new(serde_json::from_value(item).unwrap())
}

fn call(id: &str, task: Option<&str>, input: Value) -> Value {
    json!({
        "sessionUpdate":"tool_call","kind":"agent","toolCallId":id,"status":"completed",
        "title":"Agent: Details","rawInput":input,
        "_meta":{"codevisorSubagent":{"taskId":task}}
    })
}

fn answer(turn: &mut Turn, parent: &str, pos: u64, text: &str) {
    let mut payload = patch(
        &pos.to_string(),
        pos,
        text,
        0,
        text.encode_utf16().count() as u64,
    );
    payload["parentToolCallId"] = parent.into();
    payload["detailResource"]["entryKey"] = format!("message:{parent}:{pos}").into();
    turn.live(pos, &payload).unwrap();
}

fn history(turns: Vec<Turn>) -> History {
    History {
        turns: turns.into_iter().map(Arc::new).collect(),
        ..History::default()
    }
}

fn texts(history: &History) -> Vec<&str> {
    history
        .turns
        .iter()
        .map(|turn| {
            if turn.item.role == "user" {
                turn.item.text.as_str()
            } else {
                turn.response().map_or("", |(_, m)| m.text.as_str())
            }
        })
        .collect()
}

fn project(parent: &History, id: &str) -> History {
    let update = Mirror::new(agent(id)).update(parent).unwrap();
    assert_eq!(update.availability, Availability::Available);
    update.history.unwrap()
}

#[test]
fn chip_emits_the_tool_and_task_identity_with_the_swift_display_name() {
    let payload = call(
        "call",
        Some("child"),
        json!({"description":"Inspect history"}),
    );
    let mut parent = turn("first", 1, false);
    parent.live(1, &payload).unwrap();
    let source = history(vec![parent]);
    let mut current = turn("second", 2, true);
    let tool = Tool::new(&call("call", None, Value::Null));
    let event = source.open_agent(&current, &tool).unwrap();
    assert_eq!(
        event,
        OpenSubagent {
            tool_call_id: "call".into(),
            task_id: Some("child".into()),
            title: "Inspect history".into(),
            new_tab: false,
        }
    );
    let [(split, _, same), (tab, _, new)] = event.destinations();
    assert_eq!(split, "Open in Split View");
    assert_eq!(same, event);
    assert_eq!(tab, "Open in New Tab");
    assert_eq!(
        new,
        OpenSubagent {
            new_tab: true,
            ..event
        }
    );
    let other = Tool::new(&json!({"kind":"execute","toolCallId":"shell"}));
    assert!(source.open_agent(&current, &other).is_none());
    answer(&mut current, "shell", 5, "Child");
    assert_eq!(
        source.open_agent(&current, &other).unwrap().tool_call_id,
        "shell"
    );
    assert!(
        source
            .open_agent(&current, &Tool::new(&json!({"kind":"agent"})))
            .is_none()
    );
}

#[test]
fn follows_only_direct_children_including_clickable_nested_agents() {
    let mut parent = turn("parent", 1, false);
    parent.item.retryable = true;
    parent.item.stop_detail = Some("Parent error".into());
    parent.item.plan_document = Some("Parent plan".into());
    parent
        .live(1, &call("a", None, json!({"prompt":"Inspect"})))
        .unwrap();
    parent
        .live(2, &call("sibling", None, json!({"prompt":"Unrelated"})))
        .unwrap();
    answer(&mut parent, "sibling", 3, "Sibling answer");
    let mut child = call("child", Some("child-task"), json!({"prompt":"Read"}));
    child["parentToolCallId"] = "a".into();
    parent.live(4, &child).unwrap();
    answer(&mut parent, "child", 5, "Nested answer");
    answer(&mut parent, "a", 6, "Direct answer");
    parent.live(7, &patch("m", 7, "Parent", 0, 6)).unwrap();
    let mut source = history(vec![parent]);
    source.before = Some("older".into());
    source.apply_interaction(
        9,
        &json!({"sessionUpdate":"question","questionId":"ask",
        "chatItemId":"parent","questions":[{"id":"q","question":"Approve?","options":[]}]}),
    );
    let viewer = project(&source, "a");
    assert_eq!(texts(&viewer), ["Inspect", "Direct answer"]);
    assert!(viewer.before.is_none() && viewer.questions.current().is_none());
    let run = &viewer.turns[1];
    assert_eq!(run.blocks.len(), 2);
    assert!(
        !run.item.retryable && run.item.stop_detail.is_none() && run.item.plan_document.is_none()
    );
    let mut expanded = Disclosure::default();
    expanded.sections.insert("run:a:planning".into(), true);
    let rows = rows::archive(&viewer, &expanded);
    assert!(rows.iter().all(|line| matches!(line, Line::Message(row)
        if !matches!(row.kind, Kind::Error | Kind::Plugin(_) | Kind::Plan | Kind::Earlier))));
    let nested = rows
        .iter()
        .filter_map(Line::message)
        .find_map(|row| row.tool())
        .unwrap();
    let open = viewer.open_agent(run, nested).unwrap();
    assert_eq!(open.task_id.as_deref(), Some("child-task"));
    assert_eq!(
        texts(&project(&source, &open.tool_call_id)),
        ["Read", "Nested answer"]
    );
}

#[test]
fn a_follow_up_answer_back_in_the_original_turn_sorts_after_the_instruction() {
    let mut first = turn("first", 1, false);
    first
        .live(1, &call("spawn", Some("task"), json!({"prompt":"Map"})))
        .unwrap();
    answer(&mut first, "spawn", 20, "First");
    answer(&mut first, "spawn", 60, "Second");
    let mut later = turn("later", 2, false);
    let mut sent = call("send", Some("task"), json!({"message":"Next"}));
    sent["kind"] = "other".into();
    later.live(45, &sent).unwrap();
    let mut parent = history(vec![first, later]);
    let mut mirror = Mirror::new(agent("spawn"));
    let transcript = mirror.update(&parent).unwrap().history.unwrap();
    assert_eq!(texts(&transcript), ["Map", "First", "Next", "Second"]);
    assert!(mirror.update(&parent).is_none());
    let task = json!([{"id":"task","toolUseId":"send","taskType":"subagent","status":"running"}]);
    parent.active_agents = serde_json::from_value(task).unwrap();
    let running = mirror.update(&parent).unwrap().history.unwrap();
    assert!(Arc::ptr_eq(&running.turns[1], &transcript.turns[1]));
    assert!(running.turns[3].item.is_generating);
    assert!(running.turns[3].response().is_none());
    parent.active_agents = ActiveAgents::default();
    assert_eq!(
        texts(&mirror.update(&parent).unwrap().history.unwrap()),
        texts(&transcript)
    );
}

#[test]
fn new_run_ids_join_by_task_from_either_chip_and_do_not_require_a_follow_up_message() {
    let mut first = turn("first", 1, false);
    first
        .live(1, &call("spawn", Some("task"), json!({})))
        .unwrap();
    answer(&mut first, "spawn", 2, "First");
    let mut second = turn("second", 2, true);
    let mut run = call("next", Some("task"), json!({}));
    run["_meta"]["codevisorSubagent"]["continues"] = true.into();
    run["status"] = "in_progress".into();
    second.live(3, &run).unwrap();
    answer(&mut second, "next", 4, "In progress");
    second
        .live(
            5,
            &call("unrelated", Some("different"), json!({"prompt":"Other"})),
        )
        .unwrap();
    answer(&mut second, "unrelated", 6, "Not ours");
    let parent = history(vec![first, second]);
    for opened in ["spawn", "next"] {
        let viewer = project(&parent, opened);
        assert_eq!(texts(&viewer), ["First", ""]);
        let last = viewer.turns.last().unwrap();
        assert!(last.item.is_generating && last.response().is_none());
        assert_eq!(last.blocks.len(), 1);
        assert!(matches!(&last.blocks.first_key_value().unwrap().1.content,
            Content::Text(message) if message.text == "In progress"));
    }
}

#[test]
fn a_sparse_running_call_reuses_its_original_prompt_and_then_settles() {
    let mut first = turn("first", 1, false);
    first
        .live(1, &call("a", Some("task"), json!({"prompt":"Start"})))
        .unwrap();
    let mut current = turn("current", 2, true);
    let mut sparse = call("a", None, Value::Null);
    sparse["status"] = "in_progress".into();
    sparse["statePosition"] = 3.into();
    current.live(3, &sparse).unwrap();
    answer(&mut current, "a", 4, "Part");
    let mut parent = history(vec![first, current]);
    let mut viewer = Mirror::new(agent("a"));
    let start = viewer.update(&parent).unwrap().history.unwrap();
    assert_eq!(texts(&start), ["Start", ""]);
    assert!(start.turns[1].item.is_generating);
    let turn = parent.turn_mut("current").unwrap();
    let mut delta = patch("4", 4, " two", 4, 8);
    delta["parentToolCallId"] = "a".into();
    delta["detailResource"]["entryKey"] = "message:a:4".into();
    turn.live(5, &delta).unwrap();
    sparse["status"] = "completed".into();
    turn.live(6, &sparse).unwrap();
    let settled = viewer.update(&parent).unwrap().history.unwrap();
    assert_eq!(texts(&settled), ["Start", "Part two"]);
    assert!(Arc::ptr_eq(&settled.turns[0], &start.turns[0]));
    parent
        .turn_mut("current")
        .unwrap()
        .live(7, &patch("parent", 7, "Hi", 0, 2))
        .unwrap();
    assert!(viewer.update(&parent).is_none());
}

#[test]
fn an_unstarted_agent_waits_for_input_and_a_promptless_active_agent_shows_thinking() {
    let mut pending = call("agent", None, Value::Null);
    pending["statePosition"] = 1.into();
    pending["status"] = "in_progress".into();
    let mut current = turn("turn", 1, true);
    current.live(1, &pending).unwrap();
    let mut parent = history(vec![current]);
    parent.before = Some("older".into());
    let mut viewer = Mirror::new(agent("agent"));
    assert!(viewer.update(&parent).is_none());
    pending["rawInput"] = json!({"description":"Starting"});
    parent.turn_mut("turn").unwrap().live(2, &pending).unwrap();
    let update = viewer.update(&parent).unwrap();
    assert_eq!(update.availability, Availability::Available);
    assert!(viewer.take_request().is_none());
    let viewer = update.history.unwrap();
    assert_eq!(viewer.turns.len(), 1);
    assert!(viewer.turns[0].thinking && viewer.turns[0].item.is_generating);
}

#[test]
fn a_continuation_can_be_shown_while_loading_its_original_run() {
    let mut next = turn("later", 2, false);
    let mut continuation = call("next", Some("task"), json!({"message":"Continue"}));
    continuation["_meta"]["codevisorSubagent"]["continues"] = true.into();
    next.live(5, &continuation).unwrap();
    answer(&mut next, "next", 6, "Later");
    let mut parent = history(vec![next]);
    parent.before = Some("before".into());
    let mut viewer = Mirror::new(agent("next"));
    let partial = viewer.update(&parent).unwrap();
    let older = viewer.take_request().unwrap();
    assert_eq!(older, Request::Older("before".into()));
    assert_eq!(texts(&partial.history.unwrap()), ["Continue", "Later"]);
    assert!(!viewer.finished(&Request::Refresh));
    assert!(viewer.update(&parent).is_none());
    let mut earlier = assistant("earlier", 1);
    earlier["isGenerating"] = false.into();
    earlier["hasDetails"] = true.into();
    parent.prepend(page(vec![earlier], 4, None));
    assert!(viewer.finished(&older));
    assert!(viewer.update(&parent).is_none());
    let request = viewer.take_request().unwrap();
    assert_eq!(request, Request::Details("earlier".into(), "latest".into()));
    let first = parent.turn_mut("earlier").unwrap();
    first.earlier = None;
    first
        .live(1, &call("first", Some("task"), json!({"prompt":"Begin"})))
        .unwrap();
    answer(first, "first", 2, "Earlier");
    assert!(viewer.finished(&request));
    let complete = viewer.update(&parent).unwrap();
    assert_eq!(
        texts(&complete.history.unwrap()),
        ["Begin", "Earlier", "Continue", "Later"]
    );
    assert!(viewer.take_request().is_none());
}

#[test]
fn deferred_inputs_and_projected_tool_details_load_from_the_real_parent_item() {
    let mut first = turn("source", 1, false);
    let mut spawn = call("a", Some("task"), Value::Null);
    spawn["detailResource"] =
        json!({"itemId":"source","entryKey":"tool:a","fields":[{"name":"rawInput"}]});
    let mut header = spawn.clone();
    header.as_object_mut().unwrap().remove("_meta");
    first.live(1, &header).unwrap();
    first.earlier = Some("before".into());
    first.live(2, &json!({
        "sessionUpdate":"tool_call","toolCallId":"file","kind":"read","parentToolCallId":"a",
        "detailResource":{"itemId":"source","entryKey":"tool:file","fields":[{"name":"rawOutput"}]}
    })).unwrap();
    let mut parent = history(vec![first]);
    let mut viewer = Mirror::new(agent("a"));
    assert!(viewer.update(&parent).is_none());
    let before = viewer.take_request().unwrap();
    assert_eq!(before, Request::Details("source".into(), "before".into()));
    let details = |payload: &Value| {
        serde_json::from_value(json!({
        "itemId":"source", "entries":[{"key":"tool:a","position":1,"revision":1,"payload":payload}]
    })).unwrap()
    };
    parent
        .turn_mut("source")
        .unwrap()
        .details(details(&spawn))
        .unwrap();
    assert!(viewer.finished(&before));
    assert!(viewer.update(&parent).is_none());
    let request = viewer.take_request().unwrap();
    assert_eq!(
        request,
        Request::AgentInput("source".into(), (1, "tool:a".into()), 1)
    );
    spawn["rawInput"] = json!({"prompt":"Check"});
    spawn["detailResource"] = Value::Null;
    parent.turn_mut("source").unwrap().install_tool(
        &(1, "tool:a".into()),
        1,
        Arc::new(Tool::new(&spawn)),
    );
    parent
        .turn_mut("source")
        .unwrap()
        .details(details(&header))
        .unwrap();
    let original = parent.turns[0].tool("a").unwrap();
    assert_eq!(original.task_id.as_deref(), Some("task"));
    assert_eq!(original.prompt.as_deref(), Some("Check"));
    assert!(viewer.finished(&request));
    let update = viewer.update(&parent).unwrap();
    assert!(viewer.take_request().is_none());
    let mut disclosure = Disclosure::default();
    disclosure.sections.insert("run:a:planning".into(), true);
    disclosure.tools.insert("run:a:group:tool:file".into());
    let rows = rows::project(&update.history.unwrap(), &disclosure);
    let request = rows.iter().find_map(|row| row.tool_request());
    assert_eq!(
        request,
        Some(Request::Tool("source".into(), (2, "tool:file".into()), 2))
    );
}

#[test]
fn a_missing_agent_exhausts_each_deferred_cursor_once_and_bounds_older_history() {
    let mut current = turn("turn", 10, false);
    current.earlier = Some("latest".into());
    let mut parent = history(vec![current]);
    let mut viewer = Mirror::new(agent("missing"));
    for cursor in ["latest", "previous"] {
        parent.turn_mut("turn").unwrap().earlier = Some(cursor.into());
        assert!(viewer.update(&parent).is_none());
        let request = viewer.take_request().unwrap();
        assert_eq!(request, Request::Details("turn".into(), cursor.into()));
        assert!(viewer.finished(&request));
    }
    for index in 0..8 {
        parent.before = Some(index.to_string());
        assert!(viewer.update(&parent).is_none());
        let request = viewer.take_request().unwrap();
        assert_eq!(request, Request::Older(index.to_string()));
        assert!(viewer.finished(&request));
    }
    parent.before = Some("limit".into());
    let last = viewer.update(&parent).unwrap();
    assert_eq!(last.availability, Availability::Unavailable);
    assert!(viewer.take_request().is_none());
    assert!(viewer.update(&parent).is_none());
}

fn waiting_history(calls: &[(&str, &str)], tasks: Value) -> History {
    let mut top = turn("turn", 1, false);
    for (index, (key, task)) in calls.iter().enumerate() {
        top.live(
            index as u64 + 1,
            &call(key, Some(task), json!({"prompt":"Inspect"})),
        )
        .unwrap();
    }
    top.live(50, &patch("final", 50, "Done", 0, 4)).unwrap();
    let mut h = history(vec![top]);
    h.active_agents = serde_json::from_value(tasks).unwrap();
    h
}

#[test]
fn waiting_preserves_unlinked_task_descriptions_after_the_final_answer() {
    let mut h = waiting_history(
        &[],
        json!([
            {"id":"first","description":" Inspect   changes ","status":"running","taskType":"subagent"},
            {"id":"second","description":"Check","status":"running","taskType":"subagent","toolUseId":"not-loaded"},
            {"id":"second","description":"Duplicate","status":"running","taskType":"subagent"},
            {"id":"shell","description":"shell","status":"running","taskType":"shell"}
        ]),
    );
    let (_, waiting) = h.waiting_agents().unwrap();
    assert_eq!(
        waiting.label.as_deref(),
        Some("Waiting on Inspect changes and 1 more…")
    );
    assert!(waiting.agents.is_empty());
    let d = Disclosure::default();
    assert!(matches!(
        rows::timeline(&h, &d)
            .last()
            .and_then(Line::message)
            .map(|row| &row.kind),
        Some(Kind::Waiting(_))
    ));
    assert!(
        !rows::archive(&h, &d)
            .iter()
            .filter_map(Line::message)
            .any(|row| matches!(row.kind, Kind::Waiting(_)))
    );
    let latest = Arc::make_mut(&mut h.turns[0]);
    latest.item.is_generating = true;
    assert!(h.waiting_agents().is_none());
    Arc::make_mut(&mut h.turns[0]).item.is_generating = false;
    h.active_agents = ActiveAgents::default();
    assert!(h.waiting_agents().is_none());
}

#[test]
fn waiting_never_relinks_a_stale_task_to_an_unrelated_agent() {
    let mut h = waiting_history(
        &[("spawn", "current")],
        json!([
            {"id":"other","toolUseId":"spawn","taskType":"subagent","status":"running"}
        ]),
    );
    let (_, w) = h.waiting_agents().unwrap();
    assert!(w.agents.is_empty());
    assert_eq!(w.label.as_deref(), Some("Waiting on background task…"));
    for state in ["completed", "failed", "stopped", "canceled", "cancelled"] {
        h.active_agents = serde_json::from_value(
            json!([{"id":"current","toolUseId":"spawn","taskType":"subagent","status":state}]),
        )
        .unwrap();
        assert!(h.waiting_agents().is_none());
    }
}

#[test]
fn waiting_preserves_finished_chips_and_appends_new_agents_in_task_order() {
    let mut h = waiting_history(
        &[("one", "t1"), ("two", "t2"), ("three", "t3")],
        json!([
            {"id":"t2","toolUseId":"two","taskType":"subagent","status":"running"},
            {"id":"t1","toolUseId":"one","taskType":"subagent","status":"running"}
        ]),
    );
    let (_, initial) = h.waiting_agents().unwrap();
    assert_eq!(initial.agents.len(), 2);
    assert!(initial.label.is_none());
    h.active_agents = serde_json::from_value(json!([
        {"id":"t1","toolUseId":"one","taskType":"subagent","status":"running"},
        {"id":"t3","toolUseId":"three","taskType":"subagent","status":"running"}
    ]))
    .unwrap();
    let (_, mut next) = h.waiting_agents().unwrap();
    next.retain_previous(&initial);
    assert_eq!(
        next.agents
            .iter()
            .map(|a| a.tool_call_id.as_str())
            .collect::<Vec<_>>(),
        ["two", "one", "three"]
    );
    assert!(!h.agent_running("two", Some("t2")));
    assert!(h.agent_running("three", Some("t3")));
}

#[test]
fn waiting_follows_a_task_back_from_a_followup_to_its_spawn() {
    let mut h = waiting_history(
        &[("spawn", "task")],
        json!([
            {"id":"task","toolUseId":"send","taskType":"subagent","status":"running"}
        ]),
    );
    let mut sent = call("send", Some("task"), json!({"message":"Continue"}));
    sent["kind"] = "other".into();
    Arc::make_mut(&mut h.turns[0]).live(10, &sent).unwrap();
    let (_, w) = h.waiting_agents().unwrap();
    assert_eq!(w.agents.len(), 1);
    assert_eq!(w.agents[0].tool_call_id, "spawn");
}
