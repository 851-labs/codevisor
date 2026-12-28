mod refresh;
use super::*;
use crate::{
    model::History,
    rows::{Disclosure, timeline},
    tests::page,
};
use serde_json::json;

fn replies(entries: &[(&str, &str)]) -> Vec<Line> {
    let mut history = History::default();
    let items = entries
        .iter()
        .enumerate()
        .map(|(sequence, (id, text))| {
            let mut reply = crate::tests::assistant(id, sequence as u64);
            reply["text"] = json!(text);
            reply["isGenerating"] = false.into();
            reply
        })
        .collect();
    history.snapshot(page(items, 0, None));
    timeline(&history, &Disclosure::default())
}

fn matches(text: &str) -> Results {
    let lines = replies(&[("answer", text)]);
    Index::default().search(&lines, "hit", 0).1
}

#[test]
fn steps_during_a_new_query_wrap_once_results_arrive_and_only_reveal_once() {
    let mut navigation = Navigation::Searching(None, 0);
    let mut empty = Results::default();
    for forward in [false, true, false] {
        assert!(!navigation.step(forward, &mut empty));
    }
    assert!(!navigation.take_reveal());
    let mut first = matches("hit hit hit");
    assert!(navigation.publish(&mut first, &empty));
    assert_eq!(first.active, 2);
    assert!(navigation.take_reveal());
    assert!(!navigation.take_reveal());
    assert!(navigation.step(true, &mut first));
    assert_eq!(first.active, 0);
    assert!(navigation.take_reveal());
}

#[test]
fn refresh_does_not_queue_navigation_or_reveal_a_replacement_match() {
    let mut navigation = Navigation::Idle;
    let mut empty = Results::default();
    assert!(!navigation.step(false, &mut empty));
    let mut first = matches("hit hit");
    assert!(!navigation.publish(&mut first, &empty));
    assert_eq!(first.active, 0);
    assert!(!navigation.take_reveal());
    assert!(navigation.step(true, &mut first));
    let mut edited = matches("hit");
    assert!(!navigation.publish(&mut edited, &first));
    assert!(!navigation.take_reveal());
}

#[test]
fn starting_below_every_match_selects_the_nearest_occurrence_above() {
    let rows = replies(&[("a", "hit"), ("b", "hit hit"), ("c", "other")]);
    let (_, mut found) = Index::default().search(&rows, "hit", rows.len() - 1);
    assert_eq!((found.count, found.active), (3, 2));
    found.advance(1);
    assert_eq!(found.active, 0);
    found.advance(-1);
    assert_eq!(found.active, 2);
}

#[test]
fn refresh_tracks_the_same_occurrence_then_falls_back_to_the_previous_index() {
    let original = replies(&[("a", "hit"), ("b", "hit hit"), ("c", "hit")]);
    let (index, mut found) = Index::default().search(&original, "hit", 0);
    found.advance(2);

    let prepended = replies(&[
        ("older", "hit hit"),
        ("a", "hit"),
        ("b", "hit hit"),
        ("c", "hit"),
    ]);
    let (index, mut refreshed) = index.search(&prepended, "hit", 0);
    assert!(refreshed.preserve(&found));
    assert_eq!((refreshed.count, refreshed.active), (6, 4));

    let edited = replies(&[
        ("older", "hit hit"),
        ("a", "hit"),
        ("b", "hit"),
        ("c", "hit"),
    ]);
    let (index, mut fewer) = index.search(&edited, "hit", 0);
    assert!(!fewer.preserve(&refreshed));
    assert_eq!(fewer.current().unwrap().id, edited.last().unwrap().id());
    let remaining = replies(&[("a", "hit")]);
    let (_, mut removed) = index.search(&remaining, "hit", 0);
    assert!(!removed.preserve(&fewer));
    assert_eq!((removed.count, removed.active), (1, 0));
}

#[test]
fn a_ligature_has_one_hit_even_when_the_query_repeats_inside_it() {
    let text = "ﬃ";
    let rows = replies(&[("a", text)]);
    let id = rows.last().unwrap().id();
    let mut index = Index::default();
    for query in ["f", "ff", "fi", "i", "ffi"] {
        let (next, found) = index.search(&rows, query, 0);
        assert_eq!(found.count, 1, "{query}");
        assert_eq!(
            found.highlights(id, text),
            [(0..text.len(), true)],
            "{query}"
        );
        index = next;
    }
}

#[test]
fn adjacent_hits_keep_their_ordinals_and_trailing_combining_marks() {
    let text = "éﬃﬃ\u{301}Ｆf\u{300}";
    let rows = replies(&[("a", text)]);
    let (_, mut found) = Index::default().search(&rows, "F", 0);
    assert_eq!(found.count, 4);
    found.advance(2);
    assert_eq!(
        found.highlights(rows.last().unwrap().id(), text),
        [
            (2..5, false),
            (5..10, false),
            (10..13, true),
            (13..16, false)
        ]
    );
}

#[test]
fn matching_resumes_after_the_last_source_character_of_a_partial_hit() {
    let text = "fﬀff";
    let rows = replies(&[("a", text)]);
    let (_, found) = Index::default().search(&rows, "ff", 0);
    assert_eq!(found.count, 2);
    assert_eq!(
        found.highlights(rows.last().unwrap().id(), text),
        [(0..4, true), (4..6, false)]
    );
}

#[test]
fn replacing_a_row_with_the_same_folded_text_refreshes_its_visible_ordinals() {
    let original = replies(&[("answer", "ffif")]);
    let (index, mut found) = Index::default().search(&original, "f", 0);
    assert_eq!(found.count, 3);
    found.advance(1);
    let mark = Bookmark::capture("F", &found).unwrap();

    let edited = replies(&[("earlier", "ﬀ"), ("answer", "ﬃf")]);
    let (_, mut refreshed) = index.search(&edited, "F", 0);
    let mut navigation = Navigation::Restoring(mark, 0);
    assert!(!navigation.publish(&mut refreshed, &Results::default()));
    assert_eq!((refreshed.count, refreshed.active), (3, 2));
    assert_eq!(
        refreshed.highlights(original.last().unwrap().id(), "ﬃf"),
        [(0..3, false), (3..4, true)]
    );
}

#[test]
fn searching_part_of_a_ligature_highlights_the_whole_character() {
    let text = "ﬁle and cafe\u{301}";
    let rows = replies(&[("a", text)]);
    let id = rows.last().unwrap().id();
    let (index, found) = Index::default().search(&rows, "f", 0);
    let ranges = found.highlights(id, text);
    assert_eq!(ranges[0], (0.."ﬁ".len(), true));
    let (_, found) = index.search(&rows, "cafe", 0);
    let ranges = found.highlights(id, text);
    assert_eq!(&text[ranges[0].0.clone()], "cafe\u{301}");
}

#[test]
fn find_counts_only_visible_quote_excerpts_and_highlights_the_right_occurrence() {
    let excerpt = format!("Café {}", "🦐".repeat(75));
    let prompt = format!(
        "**literal** <codevisor-quote role=\"assistant\" message=\"hidden\">Café\n\t{} hidden</codevisor-quote> hidden",
        "🦐".repeat(75)
    );
    let mut history = History::default();
    history.snapshot(page(
        vec![json!({
            "id":"u","sequence":0,"role":"user","revision":1,"text":prompt,
            "isGenerating":false,"hasDetails":false
        })],
        0,
        None,
    ));
    let lines = timeline(&history, &Disclosure::default());
    let rendered = format!("**literal** “{excerpt}…” hidden");
    let (index, label) = Index::default().search(&lines, &format!("“{excerpt}…”"), 0);
    assert_eq!(label.count, 1);
    let start = "**literal** ".len();
    let end = rendered.len() - " hidden".len();
    assert_eq!(label.highlights("u:user", &rendered), [(start..end, true)]);

    let (_, found) = index.search(&lines, "hidden", 0);
    assert_eq!(found.count, 1);
    assert_eq!(
        found.highlights("u:user", &rendered),
        [(end + 1..rendered.len(), true)]
    );
}

#[test]
fn find_uses_rendered_labels_wraps_and_maps_unicode_offsets() {
    let mut history = History::default();
    history.snapshot(page(vec![
        json!({"id":"x","sequence":0,"text":"Cafe one","role":"user","revision":1,"hasDetails":false,"isGenerating":false}),
        json!({"id":"a","sequence":1,"text":"[Café **one**](https://example.com/cafe) ＣＡＦＥ one","role":"assistant","revision":1,"hasDetails":false,"isGenerating":false})
    ],0,None));
    let lines = timeline(&history, &Disclosure::default());
    let (index, mut matches) = Index::default().search(&lines, "cafe one", 1);
    assert_eq!((matches.count, matches.active), (3, 1));
    let rendered = "Café one ＣＡＦＥ one";
    let ranges = matches.highlights(lines[2].id(), rendered);
    assert_eq!(&rendered[ranges[1].0.clone()], "ＣＡＦＥ one");
    assert!(ranges[0].1);
    matches.advance(2);
    assert_eq!(matches.current().unwrap().id, "x:user");
    matches.advance(-1);
    assert_eq!(matches.active, 2);
    let (_, hidden) = index.search(&lines, "example.com", 0);
    assert_eq!(hidden.count, 0);
}

#[test]
fn archived_find_restores_the_occurrence_inside_the_same_reply_without_moving_the_viewport() {
    let mut old = matches("hit hit");
    old.active = 1;
    let mark = Bookmark::capture("Hit", &old).unwrap();
    assert_eq!(mark.query.as_ref(), "Hit");
    let mut navigation = Navigation::Restoring(mark, 0);
    let lines = replies(&[("earlier", "hit"), ("answer", "hit hit"), ("later", "hit")]);
    let mut fresh = Index::default().search(&lines, "Hit", 0).1;
    assert!(!navigation.publish(&mut fresh, &Results::default()));
    assert_eq!(fresh.active, 2);
    assert!(!navigation.take_reveal());
    assert!(navigation.step(true, &mut fresh));
    assert_eq!(fresh.active, 3);
}

#[test]
fn archived_find_handles_new_navigation_during_indexing_and_dropped_matches() {
    let mut old = matches("hit hit hit");
    old.active = 1;
    let mut navigation = Navigation::Restoring(Bookmark::capture("hit", &old).unwrap(), 0);
    let mut empty = Results::default();
    assert!(!navigation.step(true, &mut empty));
    let mut fresh = matches("hit hit hit");
    assert!(navigation.publish(&mut fresh, &empty));
    assert!(navigation.take_reveal());
    assert_eq!(fresh.active, 2);
    let mut shorter = matches("hit");
    let mut navigation = Navigation::Restoring(Bookmark::capture("hit", &old).unwrap(), 0);
    assert!(!navigation.publish(&mut shorter, &empty));
    assert_eq!(shorter.active, 0);
    assert!(!navigation.take_reveal());
}

#[test]
fn archived_find_bounds_memory_and_ignores_stale_queries() {
    let results = matches("hit hit");
    assert!(Bookmark::capture(&"🦀".repeat(257), &results).is_none());
    assert!(Bookmark::capture("other", &results).unwrap().hit.is_none());
    let mut oversized = results;
    oversized.rows[0].id = "x".repeat(513);
    assert!(Bookmark::capture("hit", &oversized).unwrap().hit.is_none());
}

#[test]
fn rapid_refinements_keep_the_last_hit_and_discard_steps_for_the_intermediate_query() {
    let rows = replies(&[("a", "pearl"), ("b", "pearls"), ("c", "pearl")]);
    let (index, mut results) = Index::default().search(&rows, "pe", 0);
    results.advance(1);
    let middle = results.current().unwrap();
    let (mut pending, first) = Navigation::Idle.refine(&results, &rows, 0);
    assert_eq!(Some(first), middle.locate(&rows));
    let mut empty = Results::default();
    assert!(!pending.step(true, &mut empty));
    let (mut last, start) = pending.refine(&empty, &rows, 0);
    let (_, mut final_hits) = index.search(&rows, "pearl", start);
    assert!(last.publish(&mut final_hits, &empty));
    assert_eq!(final_hits.current().unwrap().id, middle.id);
    assert_eq!(start, first);
}

#[test]
fn rapid_refinements_relocate_a_hit_after_pagination_and_drop_it_after_removal() {
    let rows = replies(&[("a", "pearl"), ("b", "pearls")]);
    let (_, mut results) = Index::default().search(&rows, "pe", 0);
    results.advance(1);
    let (pending, _) = Navigation::Idle.refine(&results, &rows, 0);
    let longer = replies(&[("older", "pearl"), ("a", "pearl"), ("b", "pearls")]);
    let empty = Results::default();
    let (next, start) = pending.refine(&empty, &longer, 0);
    assert_eq!(Some(start), results.current().unwrap().locate(&longer));
    let removed = replies(&[("older", "pearl"), ("a", "pearl")]);
    let (again, start) = next.refine(&empty, &removed, 1);
    assert_eq!(start, 1);
    assert_eq!(again.refine(&empty, &longer, 0).1, 0);
}

#[test]
fn rapid_refinements_do_not_reuse_a_hit_after_no_matches_or_explicit_cancellation() {
    let rows = replies(&[("a", "pearl"), ("b", "pearls")]);
    let (_, mut results) = Index::default().search(&rows, "pe", 0);
    results.advance(1);
    let (mut pending, _) = Navigation::Idle.refine(&results, &rows, 0);
    let mut empty = Results::default();
    assert!(!pending.publish(&mut empty, &Results::default()));
    assert_eq!(pending.refine(&empty, &rows, 0).1, 0);
    assert_eq!(Navigation::Idle.refine(&empty, &rows, 0).1, 0);
}

#[test]
fn case_insensitive_queries_preserve_original_sharp_s_and_sigma_ranges() {
    for (text, query) in [
        ("Straße", "strasse"),
        ("STRAẞE", "straße"),
        ("τέλος", "ΤΕΛΟΣ"),
    ] {
        let rows = replies(&[("a", text)]);
        let (_, found) = Index::default().search(&rows, query, 0);
        assert_eq!(found.count, 1, "{text}");
        assert_eq!(
            found.highlights(rows.last().unwrap().id(), text),
            [(0..text.len(), true)]
        );
    }
}
