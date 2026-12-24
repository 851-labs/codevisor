use super::*;
use crate::{
    rows::{self, Disclosure},
    tests::{assistant, page, patch},
};
use serde_json::{Value, json};

fn deferred(id: &str, sequence: u64) -> Value {
    let mut item = assistant(id, sequence);
    item["isGenerating"] = false.into();
    item["hasDetails"] = true.into();
    item
}

fn tool(id: &str, parent: Option<&str>) -> Value {
    json!({"sessionUpdate":"tool_call","toolCallId":id,"title":id,
        "parentToolCallId":parent,"kind":"execute","status":"completed"})
}

fn show(search: &mut ToolReveal, history: &History) -> (String, Disclosure) {
    let Some(Step::Show(location)) = search.next(history) else {
        panic!("expected a loaded tool");
    };
    let mut disclosure = Disclosure::default();
    let id = location.expand(&mut disclosure);
    let rows = rows::project(history, &disclosure);
    let target = rows.iter().find(|row| row.id == id).unwrap();
    assert_eq!(target.tool().unwrap().id, search.tool_call_id);
    (id, disclosure)
}

#[test]
fn expands_the_hidden_group_in_the_correct_plan_section_only() {
    let mut history = History::default();
    let mut item = deferred("turn", 1);
    item["planDocument"] = "Plan".into();
    history.snapshot(page(vec![item], 10, None));
    let turn = history.turn_mut("turn").unwrap();
    turn.live(1, &tool("planning", None)).unwrap();
    turn.live(3, &tool("first", None)).unwrap();
    turn.live(4, &tool("target", None)).unwrap();
    for n in 5..=7 {
        turn.live(n, &patch(&n.to_string(), n, "Step", 0, 4))
            .unwrap();
    }
    turn.live(8, &tool("recent", None)).unwrap();
    turn.live(9, &patch("answer", 9, "Done", 0, 4)).unwrap();
    let mut search = ToolReveal::new("target");
    assert!(
        matches!(search.next(&history), Some(Step::Load(Request::Details(id, cursor)))
        if id == "turn" && cursor == "latest")
    );
    history
        .turn_mut("turn")
        .unwrap()
        .details(
            serde_json::from_value(json!({
                "itemId":"turn","entries":[{"key":"plan","position":2,"revision":2,
                "payload":{"sessionUpdate":"plan_document"}}]
            }))
            .unwrap(),
        )
        .unwrap();
    let (id, disclosure) = show(&mut search, &history);
    assert_eq!(id, "turn:entry:tool:target");
    assert_eq!(
        disclosure.sections,
        HashMap::from([("turn:implementation".into(), true)])
    );
    assert_eq!(
        disclosure.tools,
        HashSet::from([
            "turn:implementation:history".into(),
            "turn:group:tool:first".into()
        ])
    );
    let (_, recent) = show(&mut ToolReveal::new("recent"), &history);
    assert_eq!(
        recent.tools,
        HashSet::from(["turn:group:tool:recent".into()])
    );
}

#[test]
fn reveals_a_nested_tool_through_its_ancestors_without_opening_siblings() {
    let mut history = History::default();
    history.snapshot(page(vec![deferred("turn", 0)], 8, None));
    let turn = history.turn_mut("turn").unwrap();
    for (index, (id, parent)) in [
        ("root", None),
        ("branch", Some("root")),
        ("other", Some("root")),
        ("target", Some("branch")),
        ("unrelated", Some("other")),
    ]
    .into_iter()
    .enumerate()
    {
        turn.live(index as u64 + 1, &tool(id, parent)).unwrap();
    }
    let (_, disclosure) = show(&mut ToolReveal::new("target"), &history);
    assert_eq!(
        disclosure.tools,
        HashSet::from([
            "turn:entry:tool:root".into(),
            "turn:entry:tool:branch".into()
        ])
    );
    let rows = rows::project(&history, &disclosure);
    assert!(
        !rows
            .iter()
            .any(|row| row.tool().is_some_and(|tool| tool.id == "unrelated"))
    );
}

#[test]
fn follows_detail_cursors_newest_first_and_stops_after_the_first_match() {
    let mut history = History::default();
    history.snapshot(page(
        vec![deferred("old", 0), deferred("new", 1)],
        2,
        Some("older"),
    ));
    let mut search = ToolReveal::new("match");
    for (id, cursor) in [("new", "latest"), ("new", "before"), ("old", "latest")] {
        let Some(Step::Load(request)) = search.next(&history) else {
            panic!()
        };
        assert_eq!(request, Request::Details(id.into(), cursor.into()));
        if id == "new" && cursor == "latest" {
            history.turn_mut(id).unwrap().earlier = Some("before".into());
        }
    }
    history
        .turn_mut("old")
        .unwrap()
        .live(1, &tool("match", None))
        .unwrap();
    let (id, _) = show(&mut search, &history);
    assert_eq!(id, "old:entry:tool:match");
}

#[test]
fn missing_tools_cannot_loop_on_failed_pages_or_walk_the_entire_history() {
    let items = (0..20).map(|n| deferred(&n.to_string(), n)).collect();
    let mut history = History::default();
    history.snapshot(page(items, 20, Some("more")));
    let mut search = ToolReveal::new("missing");
    for n in (8..20).rev() {
        let Some(Step::Load(request)) = search.next(&history) else {
            panic!()
        };
        assert_eq!(request, Request::Details(n.to_string(), "latest".into()));
    }
    assert!(search.next(&history).is_none());
}
