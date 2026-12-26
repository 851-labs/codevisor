use super::matches::{Matches, Options, Replacement, SizeLimit};
use crate::location::TEXT_LIMIT;

fn search(text: &str, query: &str) -> Matches {
    Matches::new(text.into(), query, Options::default()).unwrap()
}

#[test]
fn replace_uses_the_actual_selection_even_after_navigating_past_the_first_match() {
    let found = search("pearl drifts Pearl south pearl", "pearl");
    assert_eq!(found.position(&(25..30)), Some(3));
    assert_eq!(
        found.replace(25..30, true, "shell"),
        Ok(Replacement::Selection)
    );
    assert_eq!(found.next(&(25..30), false), Some(0..5));
    assert_eq!(found.next(&(25..30), true), Some(13..18));
}

#[test]
fn empty_unrelated_partial_and_multiple_selections_only_navigate() {
    let found = search("pearl drifts Pearl south pearl", "pearl");
    for (selection, single) in [(8..8, true), (6..12, true), (0..4, true), (0..5, false)] {
        assert_eq!(
            found.replace(selection, single, "shell"),
            Ok(Replacement::Select(13..18))
        );
    }
    assert_eq!(found.next(&(0..0), true), Some(25..30));
    assert_eq!(found.next(&(13..13), false), Some(13..18));
    assert_eq!(found.next(&(18..18), true), Some(13..18));
    assert_eq!(found.next(&(1..1), false), Some(13..18));
}

#[test]
fn unicode_case_matching_preserves_source_byte_offsets_and_literal_replacements() {
    let found = search("🐚 · ÉTÉ et été", "été");
    let first = found.next(&(0..0), false).unwrap();
    assert_eq!(first, 8..13);
    assert_eq!(found.replace(first, true, ""), Ok(Replacement::Selection));
    assert_eq!(found.replace_all("$1").unwrap(), "🐚 · $1 et $1");
    assert_eq!(search("Σςσ", "σ").len(), 3);
    assert_eq!(search("KKk", "k").replace_all("x").unwrap(), "xxx");
}

#[test]
fn case_and_whole_word_options_also_apply_to_manual_selections() {
    let found = Matches::new(
        "Pearl pearl pearly _pearl 珠pearl pearlÉ (pearl)".into(),
        "pearl",
        Options {
            exact: true,
            word: true,
        },
    )
    .unwrap();
    assert_eq!(found.len(), 2);
    for wrong in [0..5, 12..17, 20..25] {
        assert_ne!(found.replace(wrong, true, "x"), Ok(Replacement::Selection));
    }
    assert_eq!(
        found.replace_all("x").unwrap(),
        "Pearl x pearly _pearl 珠pearl pearlÉ (x)"
    );
}

#[test]
fn queries_are_literal_and_no_results_do_not_change_the_file() {
    assert_eq!(
        search("a.*b axb a.*b", "a.*b").replace_all("a$1").unwrap(),
        "a$1 axb a$1"
    );
    for query in ["", "missing"] {
        let found = search("abc", query);
        assert_eq!(found.next(&(1..2), false), None);
        assert_eq!(found.next(&(1..2), true), None);
        assert_eq!(found.replace(0..3, true, "x"), Ok(Replacement::None));
        assert_eq!(found.replace_all("x").unwrap(), "abc");
    }
}

#[test]
fn advancing_from_inside_a_match_can_find_an_overlapping_occurrence() {
    let found = search("ababa aba", "aba");
    assert_eq!(found.next(&(1..1), false), Some(2..5));
    assert_eq!(found.replace(2..5, true, "t"), Ok(Replacement::Selection));
    assert_eq!(found.replace_all("t").unwrap(), "tba t");
}

#[test]
fn repeated_substitution_respects_the_document_size_without_expanding_the_text() {
    let found = search(&"x".repeat(4097), "x");
    let expansion = "🐚".repeat(256);
    assert_eq!(found.replace_all(&expansion), Err(SizeLimit));
    assert_eq!(
        search(&"x".repeat(4096), "x")
            .replace_all(&expansion)
            .unwrap()
            .len(),
        TEXT_LIMIT as usize
    );
    assert_eq!(
        found.replace(0..1, true, &"y".repeat(TEXT_LIMIT as usize)),
        Err(SizeLimit)
    );
}

#[test]
fn counting_all_matches_does_not_require_painting_every_decoration() {
    let body = "a".repeat(8192);
    let found = search(&body, "a");
    let last = body.len() - 1..body.len();
    assert_eq!(found.len(), body.len());
    assert_eq!(found.position(&last), Some(body.len()));
    assert_eq!(found.next(&(0..0), true), Some(last.clone()));
    assert_eq!(found.highlights(last.clone()), vec![last]);
    assert_eq!(found.highlights(0..body.len()), vec![0..body.len()]);
    assert_eq!(found.highlights(4000..4010), vec![4000..4010]);
}

#[test]
fn scrolling_through_dense_results_paints_the_new_rows_and_retains_full_match_edges() {
    let text = "xx. ".repeat(5000);
    let found = search(&text, "xx");
    assert_eq!(found.highlights(0..8), vec![0..2, 4..6]);
    assert_eq!(
        found.highlights(18901..18905),
        vec![18900..18902, 18904..18906]
    );
    assert!(found.highlights(18902..18904).is_empty());
}
