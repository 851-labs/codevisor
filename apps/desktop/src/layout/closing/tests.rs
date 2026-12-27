use crate::layout::{Direction, Layout};

#[test]
fn closing_a_tab_prefers_its_left_neighbor_unless_it_was_the_first() {
    let mut layout = Layout::default();
    layout.reconcile(["chat", "file", "browser", "review"]);
    layout.select("file");
    layout.reconcile(["chat", "browser", "review"]);
    assert_eq!(layout.focus, "chat");
    layout.reconcile(["browser", "review"]);
    assert_eq!(layout.focus, "browser");
    layout.select("review");
    layout.reconcile(["browser"]);
    assert_eq!(layout.focus, "browser");
}

#[test]
fn closing_a_tab_uses_previous_neighbors_even_when_a_batch_adds_or_moves_tabs() {
    let mut layout = Layout::default();
    layout.reconcile(["chat", "terminal", "file", "browser", "last"]);
    layout.select("terminal");
    layout.reconcile(["chat", "new", "browser", "last"]);
    assert_eq!(layout.focus, "chat");
    layout.select("new");
    layout.reconcile(["browser", "last", "chat"]);
    assert_eq!(layout.focus, "chat");
    layout.select("browser");
    layout.reconcile(["inserted", "chat", "last"]);
    assert_eq!(layout.focus, "last");
}

#[test]
fn closing_a_split_follows_the_old_leaf_index_and_clamps_the_last_one() {
    let mut layout = Layout::default();
    layout.reconcile(["left", "top", "middle", "bottom", "other"]);
    layout.group("top", "left", Direction::Right);
    layout.group("middle", "top", Direction::Down);
    layout.group("bottom", "middle", Direction::Down);
    layout.select("middle");
    layout.reconcile(["other", "left", "top", "bottom"]);
    assert_eq!(layout.focus, "bottom");
    layout.reconcile(["left", "top", "other"]);
    assert_eq!(layout.focus, "top");
}

#[test]
fn closing_an_inactive_split_remembers_its_neighbor_without_redirecting_focus() {
    let mut layout = Layout::default();
    layout.reconcile(["left", "top", "bottom", "other"]);
    layout.group("top", "left", Direction::Right);
    layout.group("bottom", "top", Direction::Down);
    layout.select("bottom");
    layout.select("other");
    layout.reconcile(["left", "top", "other"]);
    assert_eq!(layout.focus, "other");
    layout.cycle(-1, false);
    assert_eq!(layout.focus, "top");
}

#[test]
fn closing_a_split_preserves_the_previous_leaf_index_across_floating_cards() {
    let mut layout = Layout::default();
    layout.reconcile(["main", "aux", "file", "last"]);
    layout.group("aux", "main", Direction::Right);
    layout.group("file", "aux", Direction::Down);
    layout.group("last", "file", Direction::Down);
    assert!(layout.float("file"));
    layout.select("aux");
    layout.reconcile(["main", "file", "last"]);
    assert_eq!(layout.focus, "file");
    layout.reconcile(["main", "last"]);
    assert_eq!(layout.focus, "last");
}

#[test]
fn closing_the_front_card_raises_the_successor_at_the_old_index() {
    let mut layout = Layout::default();
    layout.reconcile(["main", "one", "two", "three"]);
    layout.group("one", "main", Direction::Right);
    layout.group("two", "one", Direction::Down);
    layout.group("three", "two", Direction::Down);
    for pane in ["two", "three", "one"] {
        assert!(layout.float(pane));
    }
    layout.reconcile(["main", "two", "three"]);
    assert_eq!(layout.focus, "two");
    assert_eq!(layout.cards().last().unwrap().pane, "two");
}
