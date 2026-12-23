use super::*;

fn choice(id: &str, name: &str, enabled: bool) -> Choice {
    Choice {
        id: id.into(),
        name: name.into(),
        enabled,
        checked: false,
        icon: IconName::Bot,
        mascot: None,
    }
}

fn highlighted(results: &Results) -> Option<&str> {
    results
        .choice(results.highlighted?)
        .map(|choice| choice.id.as_str())
}

#[test]
fn active_bot_search_folds_accents_and_preserves_order_and_identity() {
    let mut results = Results::new(
        Kind::Bots,
        vec![
            choice("a", "Morning", true),
            choice("b", "Éclair", true),
            choice("c", "E\u{301}CLAIR", true),
        ],
    );
    assert_eq!(highlighted(&results), Some("a"));
    results.filter("  eclaIR ");
    assert_eq!(highlighted(&results), Some("b"));
    results.navigate(Movement::Down);
    results.navigate(Movement::Down);
    assert_eq!(highlighted(&results), Some("c"));
    results.filter("missing");
    assert_eq!(highlighted(&results), None);
    results.filter("go to bot");
    assert_eq!(highlighted(&results), Some("a"));
}

#[test]
fn machine_navigation_skips_offline_results_and_clamps_at_both_ends() {
    let mut results = Results::new(
        Kind::Machines,
        vec![
            choice("old", "Laptop", false),
            choice("m", "Mac", true),
            choice("other", "Lab", false),
            choice("pc", "PC", true),
        ],
    );
    assert_eq!(highlighted(&results), None);
    results.navigate(Movement::Up);
    assert_eq!(highlighted(&results), Some("pc"));
    results.navigate(Movement::Up);
    results.navigate(Movement::Up);
    assert_eq!(highlighted(&results), Some("m"));
    results.navigate(Movement::Last);
    assert_eq!(highlighted(&results), Some("pc"));
    results.navigate(Movement::First);
    assert_eq!(highlighted(&results), Some("m"));
    results.filter("la");
    assert_eq!(results.rows.len(), 2);
    assert_eq!(highlighted(&results), None);
    results.filter("p");
    assert_eq!(highlighted(&results), Some("pc"));
}

#[test]
fn hover_leaves_an_unfiltered_menu_empty_but_keeps_search_highlighted() {
    let mut results = Results::new(
        Kind::Machines,
        vec![
            choice("a", "Mac A", true),
            choice("b", "Mac B", true),
            choice("c", "Mac C", false),
        ],
    );
    results.hover(1, true);
    results.hover(0, false);
    assert_eq!(highlighted(&results), Some("b"));
    results.hover(1, false);
    assert_eq!(highlighted(&results), None);
    results.hover(2, true);
    assert_eq!(highlighted(&results), None);
    results.filter("mac");
    results.hover(1, true);
    results.hover(1, false);
    results.filter(" mac  ");
    assert_eq!(highlighted(&results), Some("b"));
}

#[test]
fn a_live_roster_update_preserves_the_highlight_by_bot_id_or_moves_to_a_visible_match() {
    let mut results = Results::new(
        Kind::Bots,
        vec![choice("a", "Éclair", true), choice("b", "Éclair", true)],
    );
    results.filter("ecl");
    results.navigate(Movement::Down);
    results.replace(vec![
        choice("b", "Éclair", true),
        choice("a", "Éclair", true),
    ]);
    assert_eq!(highlighted(&results), Some("b"));
    results.replace(vec![
        choice("b", "Evening", true),
        choice("a", "Éclair", true),
    ]);
    assert_eq!(highlighted(&results), Some("a"));
    results.replace(vec![choice("b", "Evening", true)]);
    assert_eq!(highlighted(&results), None);
}
