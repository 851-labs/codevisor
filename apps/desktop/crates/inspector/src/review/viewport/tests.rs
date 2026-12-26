use super::*;
use crate::git::Snapshot;
use gpui_component::diff::DiffSide::{Modified, Original};
use serde_json::{Value, json};
use std::sync::Arc;

fn file(name: &str, body: &str) -> Value {
    json!({"path": name, "status": "modified", "oldText":"one\ntwo\nthree\nfour\n", "newText":body})
}

fn page(files: Vec<Value>) -> Page {
    let snapshot: Snapshot = serde_json::from_value(json!({
        "repositoryRoot":"/repo", "base":"main", "revision":"1", "truncated":false, "files":files
    }))
    .unwrap();
    Page::prepare(Arc::new(snapshot), None, None).unwrap()
}

fn line(index: usize) -> DiffLinePosition {
    DiffLinePosition::new("b", Modified, index)
}

fn range(start: usize, end: usize) -> DiffLineRange {
    DiffLineRange::new("b", Modified, start, end)
}

#[test]
fn selecting_lines_survives_unrelated_edits_and_file_reordering() {
    let b = file("b", "one\nsecond\nthree\nfour\n");
    let prior = page(vec![file("a", "garden"), b.clone()]);
    let current = page(vec![b, file("c", "park")]);
    let mixed = DiffLineRange::new("b", Original, 2, 3).with_end_side(Modified);
    let position = Viewport::between(&prior, &current, Some(line(2)), Some(mixed.clone()));
    assert_eq!(position.top, Some(line(2)));
    assert_eq!(position.selected, Some(mixed));
}

#[test]
fn new_lines_above_move_an_unchanged_selection_even_with_reversed_endpoints() {
    let prior = page(vec![file("b", "one\n新\nthree\nfour\n")]);
    let current = page(vec![file("b", "préface\none\n新\nthree\nfour\n")]);
    let position = Viewport::between(&prior, &current, Some(line(2)), Some(range(4, 2)));
    assert_eq!(position.top, Some(line(3)));
    assert_eq!(position.selected, Some(range(5, 3)));
    let old = DiffLineRange::new("b", Original, 2, 2);
    assert_eq!(
        Viewport::between(&prior, &current, None, Some(old.clone())).selected,
        Some(old)
    );
}

#[test]
fn replacements_clear_even_selections_with_unchanged_endpoints() {
    let prior = page(vec![file("b", "one\nsecond\nthree\nfour")]);
    let current = page(vec![file("b", "one\nchanged\nthree")]);
    let position = Viewport::between(&prior, &current, Some(line(4)), Some(range(1, 3)));
    assert_eq!(position.top, Some(line(3)));
    assert_eq!(position.selected, None);
    assert_eq!(
        Viewport::between(&prior, &current, None, Some(range(1, 1))).selected,
        Some(range(1, 1))
    );
    let mixed = DiffLineRange::new("b", Original, 1, 3).with_end_side(Modified);
    assert_eq!(
        Viewport::between(&prior, &current, None, Some(mixed)).selected,
        None
    );
}

#[test]
fn removal_prefers_the_following_surviving_file_without_transferring_selection() {
    let prior = page(vec![
        file("a", "garden"),
        file("b", "second"),
        file("c", "river"),
    ]);
    let current = page(vec![file("a", "garden"), file("c", "river")]);
    let position = Viewport::between(&prior, &current, Some(line(1)), Some(range(1, 1)));
    assert_eq!(position.header.as_deref(), Some("c"));
    assert!(position.top.is_none() && position.selected.is_none());
}

#[test]
fn changing_the_root_base_or_picker_starts_a_fresh_view() {
    let prior = page(vec![file("b", "garden")]);
    for index in 0..3 {
        let mut other = page(vec![file("b", "garden")]);
        match index {
            0 => Arc::get_mut(&mut other.data).unwrap().repository_root = "/new".into(),
            1 => Arc::get_mut(&mut other.data).unwrap().base = Some("release".into()),
            _ => other.target = Some("/repo/b".into()),
        }
        let position = Viewport::between(&prior, &other, Some(line(1)), Some(range(1, 1)));
        assert!(position.top.is_none() && position.selected.is_none() && position.header.is_none());
    }
}

#[test]
fn only_confirmed_context_in_the_same_file_survives_a_refresh() {
    let rows = (1..=13).map(|n| format!("row {n}\n")).collect::<String>();
    let b = json!({"path":"b","status":"modified","oldText":format!("old\n{rows}end"),
         "newText":format!("new\nadded\n{rows}after")});
    let prior = page(vec![b.clone()]);
    let next = page(vec![file("a", "added"), b]);
    let mut reading = Reading::default();
    for n in [3, 4, 5, 13, 14, 15] {
        reading.observe(&prior.prepared, &line(n));
    }
    assert!(reading.revealed.is_empty());
    reading.observe(&prior.prepared, &line(7));
    reading.observe(&prior.prepared, &DiffLinePosition::new("b", Original, 8));
    assert_eq!(reading.revealed.len(), 1);
    reading.refresh(&prior, &next);
    assert_eq!(reading.revealed.len(), 1);
    reading.refresh(&next, &page(vec![file("b", "edited")]));
    assert!(reading.revealed.is_empty());
}

#[test]
fn keeping_the_same_scroll_position_does_not_keep_adding_the_header_height() {
    let mut reading = Reading::default();
    reading.landed(line(22), Some(line(20)));
    assert_eq!(reading.anchor(Some(line(20))), Some(line(22)));
    assert_eq!(reading.anchor(Some(line(19))), Some(line(19)));
    assert_eq!(reading.anchor(None), None);
}

#[test]
fn unified_deletions_anchor_the_original_side_until_the_added_block_is_visible() {
    let prior = page(vec![file("b", "one\nreplacement\nupdated\nmore\nfour\n")]);
    let deleted = |n| DiffLinePosition::new("b", Original, n);
    let anchor = |old, new| prefer(&prior.prepared, Some(deleted(old)), Some(line(new)));
    assert_eq!(anchor(2, 1), Some(deleted(2)));
    assert_eq!(anchor(2, 2), Some(deleted(2)));
    assert_eq!(anchor(3, 4), Some(line(4)));
    assert_eq!(anchor(4, 4), Some(line(4)));
    assert_eq!(anchor(4, 5), Some(line(5)));
}

#[test]
fn partial_context_must_not_expand_an_entire_long_file_on_refresh() {
    let rows = "unchanged\n".repeat(100);
    let prior = page(vec![
        json!({"path":"b","status":"modified","oldText":format!("old\n{rows}end"),
         "newText":format!("new\n{rows}after")}),
    ]);
    let mut reading = Reading::default();
    reading.observe(&prior.prepared, &line(15));
    assert!(reading.revealed.is_empty());
}

#[test]
fn short_context_is_visible_without_becoming_an_expanded_fold() {
    for (before, after) in [(false, true), (true, true), (true, false)] {
        for hidden in [1, 2, 3, 4, 20, 21] {
            let leading = if before { 3 } else { 0 };
            let trailing = if after { 3 } else { 0 };
            let same = (0..hidden + leading + trailing)
                .map(|i| format!("unchanged {i}\n"))
                .collect::<String>();
            let body = |label: &str| {
                let first = if before {
                    format!("{label} first\n")
                } else {
                    String::new()
                };
                let last = if after {
                    format!("{label} last\n")
                } else {
                    String::new()
                };
                format!("{first}{same}{last}")
            };
            let current = page(vec![
                json!({"path":"b","status":"modified","oldText":body("old"),"newText":body("new")}),
            ]);
            let start = usize::from(before) + leading + 1;
            let mut reading = Reading::default();
            for side in [Original, Modified] {
                for row in [start, start + hidden - 1] {
                    reading.observe(&current.prepared, &DiffLinePosition::new("b", side, row));
                }
            }
            let expected = if (4..=20).contains(&hidden) {
                vec![line(start)]
            } else {
                vec![]
            };
            assert_eq!(
                reading.revealed, expected,
                "before {before}, after {after}, hidden {hidden}"
            );
        }
    }
}
