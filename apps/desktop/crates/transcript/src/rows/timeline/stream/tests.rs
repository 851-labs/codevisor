use super::*;
use crate::{
    api::Item,
    rows::{Kind, archive, timeline},
    tests::patch,
};
use serde_json::{from_value, json};

fn history() -> History {
    let user = Turn::new(Item {
        id: "question".into(),
        role: "user".into(),
        text: "What changed?".into(),
        ..Default::default()
    });
    let assistant = Turn::new(Item {
        id: "turn".into(),
        role: "assistant".into(),
        is_generating: true,
        ..Default::default()
    });
    History {
        turns: vec![Arc::new(user), Arc::new(assistant)],
        before: Some("earlier".into()),
        ..Default::default()
    }
}

fn stream_next(turn: &mut Turn, index: u64, final_answer: bool) {
    let mut entry = patch(&index.to_string(), index, "Step", 0, 4);
    entry["phase"] = if final_answer { "final" } else { "commentary" }.into();
    turn.live(index, &entry).unwrap();
}

fn update(
    previous: &History,
    next: &History,
    chat: bool,
    disclosure: &Disclosure,
) -> Option<Vec<Line>> {
    let project = if chat { timeline } else { archive };
    let mut rows = project(previous, disclosure);
    let update = RowUpdate::streaming(previous, next, &rows, disclosure, chat)?;
    assert!(update.keep > 0 && update.keep < rows.len());
    let first = rows[0].id().as_ptr();
    update.apply(&mut rows);
    assert_eq!(first, rows[0].id().as_ptr());
    let expected = project(next, disclosure);
    assert_eq!(rows.len(), expected.len());
    for (a, b) in rows.iter().zip(expected) {
        assert_eq!(a.id(), b.id());
        assert!(a.unchanged(&b), "{}", a.id());
        if let (Some(a), Some(b)) = (a.message(), b.message()) {
            assert_eq!(a.depth, b.depth);
            assert_eq!(a.gap, b.gap);
            assert_eq!(a.earlier_history, b.earlier_history);
        }
    }
    Some(rows)
}

#[test]
fn new_work_and_final_answers_match_the_complete_chat_and_archive() {
    let mut log = history();
    for index in 1..=9 {
        let mut next = log.clone();
        stream_next(next.turn_mut("turn").unwrap(), index, index == 9);
        for chat in [true, false] {
            for expanded in [true, false] {
                let mut disclosure = Disclosure::default();
                if expanded {
                    disclosure.tools.insert("turn:planning:history".into());
                }
                let rows = update(&log, &next, chat, &disclosure).unwrap();
                if index == 9 {
                    assert!(rows.iter().any(|line| line.id() == "turn:entry:message::8"));
                    assert!(rows.last().unwrap().message().unwrap().timeline.is_none());
                }
            }
        }
        log = next;
    }
    let mut finished = log.clone();
    finished.turn_mut("turn").unwrap().item.is_generating = false;
    let rows = update(&log, &finished, true, &Disclosure::default()).unwrap();
    assert!(!rows.iter().any(|line| line.id() == "turn:entry:message::8"));
}

#[test]
fn a_late_failure_keeps_the_prompt_and_includes_the_stop_notice() {
    let previous = history();
    let mut next = previous.clone();
    let turn = next.turn_mut("turn").unwrap();
    turn.item.is_generating = false;
    turn.item.stop_kind = Some("usageLimit".into());
    let rows = update(&previous, &next, true, &Disclosure::default()).unwrap();
    assert!(matches!(
        rows.last().unwrap().message().unwrap().kind,
        Kind::Error
    ));
}

fn requires_full(old: &History, new: &History) {
    assert!(update(old, new, true, &Disclosure::default()).is_none());
}

#[test]
fn paging_hydration_and_replacement_rebuild_rows_even_with_identical_ids() {
    let previous = history();
    let mut next = previous.clone();
    next.before = None;
    requires_full(&previous, &next);
    let mut next = previous.clone();
    next.turn_mut("question").unwrap().item.text = "Different prompt".into();
    requires_full(&previous, &next);
    next.turns.remove(0);
    requires_full(&previous, &next);
    let mut next = previous.clone();
    next.turn_mut("turn").unwrap().item.id = "replaced".into();
    requires_full(&previous, &next);
    let mut next = previous.clone();
    next.turn_mut("turn").unwrap().item.origin = Some("event".into());
    requires_full(&previous, &next);
}

#[test]
fn cross_turn_plugins_and_interactions_use_the_complete_timeline() {
    let previous = history();
    let mut next = previous.clone();
    let item = &mut next.turn_mut("turn").unwrap().item;
    item.apps = crate::plugin::decode_apps(
        &json!([{"viewId":"app","serverId":"plugin","resourceUri":"ui://chart"}]),
    );
    assert_eq!(item.apps.len(), 1);
    requires_full(&previous, &next);
    requires_full(&next, &previous);
    let mut next = previous.clone();
    let question=from_value(json!({"sessionUpdate":"question","questionId":"ask","message":"Choose","questions":[{"id":"color","question":"Color?","allowsOther":true}]})).unwrap();
    assert!(next.questions.update(4, Some(Arc::new(question))));
    requires_full(&previous, &next);
    requires_full(&next, &previous);
}

#[test]
fn settled_setup_rows_survive_but_new_or_active_setup_rows_require_reconciliation() {
    let mut previous = history();
    let mut setup:crate::setup::Setup=from_value(json!({"id":"setup","kind":"worktree","state":"finished","createdAt":"now","afterItemId":"question"})).unwrap();
    let mut next = previous.clone();
    next.setups.push(Arc::new(setup.clone()));
    requires_full(&previous, &next);
    previous = next.clone();
    stream_next(next.turn_mut("turn").unwrap(), 1, false);
    let rows = update(&previous, &next, true, &Disclosure::default()).unwrap();
    assert_eq!(rows.iter().filter(|r| r.id() == "setup").count(), 1);
    setup.after_item_id = Some("turn".into());
    previous.setups = vec![Arc::new(setup)];
    next.setups = previous.setups.clone();
    requires_full(&previous, &next);
}
