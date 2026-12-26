use super::*;
use crate::{
    api::Item,
    common_ends,
    drag::Extent,
    feed::Request,
    model::History,
    rows::{Line, WorkLocation, timeline, worked},
    tests::patch,
};
use serde_json::json;

fn commentary(turn: &mut Turn, position: u64) {
    let mut entry = patch(&position.to_string(), position, "Step", 0, 4);
    entry["phase"] = "commentary".into();
    turn.live(position, &entry).unwrap();
}

fn live_turn() -> Turn {
    let mut turn = Turn::new(Item {
        role: "assistant".into(),
        id: "turn".into(),
        is_generating: true,
        ..Default::default()
    });
    for position in 1..=4 {
        commentary(&mut turn, position);
    }
    turn
}

fn history(turn: Turn) -> History {
    History {
        turns: vec![Arc::new(turn)],
        ..Default::default()
    }
}

fn row<'a>(lines: &'a [Line], id: &str) -> &'a Row {
    lines
        .iter()
        .find(|line| line.id() == id)
        .unwrap()
        .message()
        .unwrap()
}

#[test]
fn revealing_a_single_skill_does_not_require_a_group_disclosure() {
    let mut turn = live_turn();
    for (position, id, title, parent) in [
        (5, "skill", "codevisor.skills", None),
        (6, "nested", "read", Some("skill")),
    ] {
        turn.live(
            position,
            &json!({
                "sessionUpdate":"tool_call","toolCallId":id,"parentToolCallId":parent,
                "title":title,"kind":"other","status":"completed"
            }),
        )
        .unwrap();
        if position == 5 {
            let mut single = Disclosure::default();
            WorkLocation::tool(&turn, id).unwrap().expand(&mut single);
            assert!(single.tools.is_empty());
        }
    }
    let mut state = Disclosure::default();
    let skill = WorkLocation::tool(&turn, "skill")
        .unwrap()
        .expand(&mut state);
    assert!(state.tools.is_empty());
    let target = WorkLocation::tool(&turn, "nested")
        .unwrap()
        .expand(&mut state);
    assert_eq!(state.tools.len(), 1);
    assert!(state.tools.contains(&skill));
    let rows = timeline(&history(turn), &state);
    assert_eq!(row(&rows, &target).depth, 1);
    assert!(
        !rows
            .iter()
            .filter_map(Line::message)
            .any(|r| matches!(r.kind, Kind::Group { .. }))
    );
}

#[test]
fn commentary_keeps_copy_and_quote_clear_of_the_next_tool() {
    let mut turn = live_turn();
    turn.live(
        5,
        &json!({
            "sessionUpdate":"tool_call","toolCallId":"check",
            "title":"codevisor.execute","kind":"other","status":"completed",
            "rawInput":{"description":"Check tool labels"}
        }),
    )
    .unwrap();
    let mut state = Disclosure::default();
    let key = WorkLocation::tool(&turn, "check")
        .unwrap()
        .expand(&mut state);
    let lines = timeline(&history(turn), &state);
    let tool = row(&lines, &key);
    let note = row(&lines, "turn:entry:message::4");
    let marks = note.timeline.unwrap();
    assert_eq!(marks.part, TimelinePart::Commentary);
    assert!(marks.rail_above && marks.rail_below);
    assert_eq!(marks.action_offset(note.depth), (-48., -6.));
    assert_eq!(tool.gap, 0.);
    let last = tool.timeline.unwrap();
    assert_eq!(last.part, TimelinePart::Icon);
    assert!(last.rail_above && !last.rail_below);
    let original = Line::Message(tool.clone());
    let mut moved = tool.clone();
    moved.gap = 8.;
    assert!(!original.unchanged(&Line::Message(moved)));
}

#[test]
fn streaming_moves_the_recent_boundary_without_closing_earlier_steps() {
    let mut history = history(live_turn());
    let mut disclosure = Disclosure::default();
    let closed = timeline(&history, &disclosure);
    assert!(!disclosure.toggle(row(&closed, "turn:planning")));
    let toggle = row(&closed, "turn:planning:history");
    assert_eq!(toggle.kind, Kind::EarlierSteps(1));
    assert!(disclosure.toggle(toggle));
    let opened = timeline(&history, &disclosure);
    assert_eq!(common_ends(&closed, &opened), (1, 3));
    assert_eq!(opened.last().unwrap().id(), "turn:entry:message::4");
    let start = toggle.timeline.unwrap();
    assert_eq!(start.part, TimelinePart::Icon);
    assert!(!start.rail_above && start.rail_below);
    assert_eq!(toggle.gap, 12.);
    let first = row(&opened, "turn:entry:message::1")
        .earlier_history
        .as_ref()
        .unwrap();
    assert_eq!(first.recent, "turn:entry:message::2");
    assert!(row(&opened, "turn:planning").earlier_history.is_none());

    let turn = history.turn_mut("turn").unwrap();
    commentary(turn, 5);
    turn.live(6, &json!({"sessionUpdate":"agent_thought_chunk"}))
        .unwrap();
    let streamed = timeline(&history, &disclosure);
    let thinking = row(&streamed, "turn:activity").timeline.unwrap();
    assert_eq!(thinking.part, TimelinePart::Thinking);
    assert!(thinking.rail_above && !thinking.rail_below);
    let target = row(&streamed, "turn:activity")
        .earlier_history
        .as_ref()
        .unwrap();
    assert_eq!(target.recent, "turn:entry:message::3");
    assert_eq!(target.key, first.key);
    assert!(disclosure.collapse(target));
    let folded = timeline(&history, &disclosure);
    assert_eq!(row(&folded, &target.key).kind, Kind::EarlierSteps(2));
    assert_eq!(common_ends(&streamed, &folded), (1, 4));
    assert!(
        folded
            .iter()
            .filter_map(Line::message)
            .all(|r| r.earlier_history.is_none())
    );
    assert!(disclosure.toggle(row(&folded, &target.key)));
    assert!(
        timeline(&history, &disclosure)
            .iter()
            .any(|r| r.id() == "turn:entry:message::1")
    );
}

fn split_history() -> (History, Disclosure) {
    let mut turn = live_turn();
    turn.item.plan_document = Some("Plan".into());
    turn.live(5, &json!({"sessionUpdate":"plan_document"}))
        .unwrap();
    for (position, id, parent) in [
        (6, "root", None),
        (7, "child", Some("root")),
        (8, "read", None),
    ] {
        turn.live(
            position,
            &json!({
                "sessionUpdate":"tool_call","toolCallId":id,"parentToolCallId":parent,
                "kind":"read","title":id,"status":"completed"
            }),
        )
        .unwrap();
    }
    for position in 9..=11 {
        commentary(&mut turn, position);
    }
    let mut disclosure = Disclosure::default();
    for tool in ["child", "read"] {
        WorkLocation::tool(&turn, tool)
            .unwrap()
            .expand(&mut disclosure);
    }
    let history = history(turn);
    for id in ["turn:planning", "turn:planning:history"] {
        let lines = timeline(&history, &disclosure);
        assert!(disclosure.toggle(row(&lines, id)));
    }
    (history, disclosure)
}

#[test]
fn collapsing_revealed_tools_preserves_other_sections_and_nested_disclosures() {
    let (history, mut disclosure) = split_history();
    let opened = timeline(&history, &disclosure);
    let child = row(&opened, "turn:entry:tool:child");
    assert_eq!(child.depth, 1);
    let detail = child.timeline.unwrap();
    assert_eq!(detail.part, TimelinePart::Detail { first: true });
    assert!(detail.rail_above && detail.rail_below && detail.ends_line);
    let target = child.earlier_history.as_ref().unwrap();
    assert_eq!(target.recent, "turn:entry:message::9");
    for id in ["turn:entry:tool:read", "turn:entry:message::11"] {
        assert_eq!(row(&opened, id).earlier_history.as_ref(), Some(target));
    }
    assert!(row(&opened, "turn:plan").earlier_history.is_none());
    assert!(disclosure.collapse(target));
    let folded = timeline(&history, &disclosure);
    assert_eq!(
        row(&folded, "turn:implementation:history").kind,
        Kind::EarlierSteps(2)
    );
    assert!(
        row(&folded, "turn:entry:message::1")
            .earlier_history
            .is_some()
    );
    assert!(disclosure.toggle(row(&folded, &target.key)));
    let restored = timeline(&history, &disclosure);
    assert!(
        opened
            .iter()
            .map(Line::id)
            .eq(restored.iter().map(Line::id))
    );
}

#[test]
fn finishing_implementation_keeps_expanded_planning_history() {
    let (mut history, disclosure) = split_history();
    let mut answer = patch("answer", 12, "Done", 0, 4);
    answer["phase"] = "final".into();
    history.turn_mut("turn").unwrap().live(12, &answer).unwrap();
    let streaming = timeline(&history, &disclosure);
    assert!(matches!(
        row(&streaming, "turn:planning").kind,
        Kind::Header {
            expandable: true,
            expanded: true,
            ..
        }
    ));
    assert!(matches!(
        row(&streaming, "turn:implementation").kind,
        Kind::Header {
            expandable: false,
            expanded: true,
            ..
        }
    ));
    assert!(row(&streaming, "turn:plan").timeline.is_none());
    assert!(
        !row(&streaming, "turn:entry:message::4")
            .timeline
            .unwrap()
            .rail_below
    );
    assert!(
        !row(&streaming, "turn:entry:tool:root")
            .timeline
            .unwrap()
            .rail_above
    );
    history.turn_mut("turn").unwrap().item.is_generating = false;
    let finished = timeline(&history, &disclosure);
    assert!(
        row(&finished, "turn:entry:message::1")
            .earlier_history
            .is_some()
    );
    assert!(matches!(
        row(&finished, "turn:implementation").kind,
        Kind::Header {
            expanded: false,
            ..
        }
    ));
    let answer = row(&finished, "turn:entry:message::answer");
    assert_eq!(answer.text(), Some("Done"));
    assert!(answer.earlier_history.is_none());
}

#[test]
fn streaming_a_final_answer_keeps_work_open_without_overwriting_the_saved_choice() {
    let now = "2026-12-24T14:00:05Z".parse().unwrap();
    for saved in [true, false] {
        let mut turn = live_turn();
        turn.item.started_at = Some("2026-12-24T14:00:00Z".into());
        assert_eq!(worked(&turn, false, now), "Working for 5s");
        let mut answer = patch("answer", 5, "Step five", 0, 9);
        answer["phase"] = "final".into();
        turn.live(5, &answer).unwrap();
        assert_eq!(worked(&turn, false, now), "Worked for 5s");
        let mut history = history(turn);
        let mut state = Disclosure::default();
        state.sections.insert("turn:planning".into(), saved);
        let live = timeline(&history, &state);
        let header = row(&live, "turn:planning");
        assert!(!state.toggle(header));
        let note = row(&live, "turn:entry:message::4");
        assert!(!note.timeline.unwrap().rail_below);
        let answer = row(&live, "turn:entry:message::answer");
        assert!(answer.timeline.is_none());
        assert_eq!(answer.gap, 12.);
        let (_, hits) = crate::find_index::Index::default().search(&live, "step", 0);
        assert_eq!(hits.count, 1);
        assert_eq!(hits.current().unwrap().id, answer.id);
        let mut selection =
            Extent::within(live.len() - 1, &answer.id, 5..9, answer.text().unwrap());

        history.turn_mut("turn").unwrap().item.is_generating = false;
        let settled = timeline(&history, &state);
        assert!(selection.remap(&settled));
        assert_eq!(selection.endpoint_text(settled.len() - 1), Some("five"));
        assert_eq!(settled.iter().any(|line| line.id() == note.id), saved);
        assert!(state.toggle(row(&settled, "turn:planning")));
        let toggled = timeline(&history, &state);
        assert_eq!(toggled.iter().any(|line| line.id() == note.id), !saved);
        assert_eq!(row(&toggled, &answer.id).text(), Some("Step five"));
    }
}

#[test]
fn opening_deferred_work_loads_from_the_header_and_only_pages_older_work_in_the_rail() {
    let mut history = history(Turn::new(Item {
        id: "turn".into(),
        role: "assistant".into(),
        text: "Done".into(),
        text_position: Some(5),
        has_details: true,
        ..Default::default()
    }));
    let mut state = Disclosure::default();
    let closed = timeline(&history, &state);
    let header = row(&closed, "turn:planning");
    assert_eq!(header.worked_request(), None);
    assert!(state.toggle(header));
    let opened = timeline(&history, &state);
    assert!(opened.iter().map(Line::id).eq(closed.iter().map(Line::id)));
    assert_eq!(
        row(&opened, "turn:planning").worked_request(),
        Some(Request::Details("turn".into(), "latest".into()))
    );

    let page = serde_json::from_value(json!({
        "itemId":"turn", "previousBefore":"older",
        "entries":[{"key":"message::1","position":1,"revision":1,"payload":patch("1",1,"Step",0,4)}]
    }))
    .unwrap();
    history.turn_mut("turn").unwrap().details(page).unwrap();
    let loaded = timeline(&history, &state);
    assert_eq!(row(&loaded, "turn:planning").worked_request(), None);
    let earlier = row(&loaded, "turn:earlier").timeline.unwrap();
    assert_eq!(earlier.part, TimelinePart::Icon);
    assert!(!earlier.rail_above && earlier.rail_below);
    let step = row(&loaded, "turn:entry:message::1").timeline.unwrap();
    assert!(step.rail_above && !step.rail_below);
    assert_eq!(loaded.last().unwrap().id(), closed.last().unwrap().id());
}

#[test]
fn an_open_lone_call_keeps_its_details_when_the_group_grows() {
    let mut history = history(live_turn());
    let mut state = Disclosure::default();
    let call = |id: &str| {
        json!({
            "sessionUpdate":"tool_call","toolCallId":id,"kind":id,
            "status":"completed","title":format!("Finished {id}"),"rawOutput":"ok"
        })
    };
    history
        .turn_mut("turn")
        .unwrap()
        .live(5, &call("read"))
        .unwrap();
    let first = timeline(&history, &state);
    let read = row(&first, "turn:entry:tool:read");
    assert_eq!(read.text(), Some("Finished read"));
    assert!(state.toggle(read));
    history
        .turn_mut("turn")
        .unwrap()
        .live(6, &call("search"))
        .unwrap();
    let grouped = timeline(&history, &state);
    let group = row(&grouped, "turn:group:tool:read");
    assert!(
        matches!(&group.kind, Kind::Group { latest, expanded: true, .. } if latest.1 == "tool:search")
    );
    assert!(!group.timeline.unwrap().ends_line);
    assert!(state.tools.contains(&read.id));
    let detail = row(&grouped, &read.id).timeline.unwrap();
    assert_eq!(detail.part, TimelinePart::Detail { first: true });
    assert!(!detail.rail_above && !detail.rail_below);
    assert!(state.toggle(group));
    assert!(
        !timeline(&history, &state)
            .iter()
            .any(|line| line.id() == read.id)
    );
    assert!(state.tools.contains(&read.id));
}

#[test]
fn compaction_alone_does_not_offer_an_empty_work_disclosure() {
    let mut turn = Turn::new(Item {
        role: "assistant".into(),
        id: "turn".into(),
        text: "Done".into(),
        text_position: Some(2),
        ..Default::default()
    });
    turn.live(
        1,
        &json!({"sessionUpdate":"context_compaction","status":"completed"}),
    )
    .unwrap();
    let lines = timeline(&history(turn), &Disclosure::default());
    assert!(matches!(
        row(&lines, "turn:planning").kind,
        Kind::Header {
            expandable: false,
            ..
        }
    ));
}
