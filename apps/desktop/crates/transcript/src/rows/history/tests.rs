use super::*;
use crate::{
    api::Item,
    common_ends,
    model::History,
    rows::{Line, WorkLocation, timeline},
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
    assert!(
        tool.gap >= 22.,
        "message actions need 22px, got {}",
        tool.gap
    );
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
    assert_eq!(common_ends(&closed, &opened), (1, 4));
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
    let (mut history, mut disclosure) = split_history();
    let live = history.turns[0].clone();
    let turn = history.turn_mut("turn").unwrap();
    turn.live(12, &patch("answer", 12, "Done", 0, 4)).unwrap();
    turn.item.is_generating = false;
    disclosure.finish_live_work(&live);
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
