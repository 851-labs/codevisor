use super::*;

fn lookup(rows: &[Line]) -> Results {
    Index::default().search(rows, "CAFE", 0).1
}

fn refresh(previous: &[Line], next: &[Line], keep: usize, selected: usize) {
    let mut current = lookup(previous);
    current.active = selected;
    let mut expected = lookup(next);
    let preserved = expected.preserve(&current);
    assert_eq!(
        current.replace_suffix(keep, lookup(&next[keep..])),
        preserved
    );
    assert_eq!(current.active, expected.active);
    assert_eq!(current.count, expected.count);
    assert_eq!(current.rows.len(), expected.rows.len());
    for (a, b) in current.rows.iter().zip(&expected.rows) {
        assert_eq!(a.indices, b.indices);
        assert_eq!(a.id, b.id);
        assert_eq!(a.line, b.line);
        assert_eq!(a.locate(next), Some(b.line));
    }
}

#[test]
fn new_hits_preserve_the_selected_match_in_the_prefix_or_the_live_response() {
    let earlier = replies(&[("old", "Café — cafe")]);
    let mut original = earlier.clone();
    original.extend(replies(&[("live", "cafe CAFE")]));
    for text in ["None", "Café", "cafe CAFE café", "**café** and CAFE"] {
        let mut changed = earlier.clone();
        changed.extend(replies(&[("live", text)]));
        for selected in 0..4 {
            refresh(&original, &changed, earlier.len(), selected);
        }
    }
}

#[test]
fn growing_and_shrinking_replies_update_offsets_and_wraparound() {
    let mut lines = replies(&[
        ("old", "Café"),
        ("prior", "cafe cafe"),
        ("next", "No hit"),
        ("live", "CAFE"),
    ]);
    let mut results = lookup(&lines);
    results.advance(-1);
    let last = results.current().unwrap().id.clone();
    lines.drain(2..4);
    assert!(results.replace_suffix(2, lookup(&lines[2..])));
    assert_eq!(results.active, 1);
    assert_eq!(results.count, 2);
    assert_eq!(results.current().unwrap().id, last);
    results.advance(1);
    assert_eq!(results.current().unwrap().locate(&lines), Some(1));
    results.advance(-1);
    assert_eq!(results.current().unwrap().locate(&lines), Some(5));
}

#[test]
fn a_new_first_match_or_a_lost_last_match_has_no_stale_highlight() {
    let previous = replies(&[("prefix", "none"), ("live", "none")]);
    let active = replies(&[("prefix", "none"), ("live", "café")]);
    refresh(&previous, &active, 2, 0);
    refresh(&active, &previous, 2, 0);
    let result = lookup(&active);
    let mut moved = replies(&[("added", "other")]);
    moved.extend(active);
    assert_eq!(result.current().unwrap().locate(&moved), Some(5));
    assert_eq!(result.current().unwrap().locate(&[]), None);
}
#[test]
fn a_wrapped_phrase_can_be_found_and_highlighted_across_markdown_styles() {
    let rows = replies(&[("live", "Blue\n**Indigo**\r\nViolet")]);
    let (_, results) = Index::default().search(&rows, "Blue Indigo", 0);
    let hit = results.current().unwrap();
    assert_eq!(results.count, 1);
    assert_eq!(
        results.highlights(&hit.id, "Blue Indigo Violet\n"),
        [(0..11, true)]
    );
    let hard = replies(&[("live", "Blue  \nIndigo")]);
    assert_eq!(Index::default().search(&hard, "Blue Indigo", 0).1.count, 0);
}
