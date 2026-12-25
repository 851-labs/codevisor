use super::*;
use crate::layout::Direction;
use std::time::Duration;

fn panes() -> Layout {
    let mut layout = Layout::default();
    layout.reconcile(["file", "browser", "hidden"]);
    layout.group("file", "browser", Direction::Left);
    layout
}

#[test]
fn a_native_click_changes_the_selected_leaf_without_switching_tabs() {
    let layout = panes();
    let now = Instant::now();
    let mut presses = Presses::default();
    assert!(!presses.accept("gone", &layout, now));
    assert!(!presses.accept("hidden", &layout, now));
    assert!(presses.accept("browser", &layout, now));
}

#[test]
fn a_late_event_does_not_win_over_a_sibling_or_an_explicit_selection() {
    let layout = panes();
    let now = Instant::now();
    let later = now + Duration::from_millis(3);
    let mut presses = Presses::default();
    assert!(!presses.accept("file", &layout, later));
    assert!(!presses.accept("browser", &layout, now));
    let mut presses = Presses::default();
    presses.selected(later);
    assert!(!presses.accept("browser", &layout, now));
    assert!(presses.accept("browser", &layout, later + Duration::from_millis(1)));
}

#[test]
fn active_floating_pages_participate_but_closed_and_hidden_pages_do_not() {
    let mut layout = panes();
    assert!(layout.float("browser"));
    layout.select("file");
    let mut presses = Presses::default();
    assert!(presses.accept("browser", &layout, Instant::now()));
    layout.select("hidden");
    assert!(!presses.accept("browser", &layout, Instant::now()));
    layout.reconcile(["hidden", "file"]);
    layout.select("file");
    assert!(!presses.accept("browser", &layout, Instant::now()));
}
