use super::*;
use crate::layout::{
    Direction::{self, Down, Right},
    floating::Size,
};

fn triple(direction: Direction) -> Layout {
    let mut layout = Layout::default();
    layout.reconcile(["a", "b", "c"]);
    layout.group("b", "a", direction);
    layout.group("c", "b", direction);
    layout
}

fn share(tree: &Tree, expected: f64) {
    let actual = tree.splits()[0].fractions[0];
    assert!(
        (actual - expected).abs() < 0.000001,
        "{actual} != {expected}"
    );
}

#[test]
fn closing_one_of_three_siblings_preserves_the_other_two_shares() {
    for direction in [Right, Down] {
        let mut layout = triple(direction);
        let tab = layout.tab_id(layout.active().unwrap()).to_owned();
        layout.reconcile(["a", "c"]);
        let tree = layout.active().unwrap();
        share(tree, 2. / 3.);
        assert_eq!(layout.focus, "c");
        assert_eq!(layout.tab_id(tree), tab);
        let stable = layout.clone();
        layout.reconcile(["a", "c"]);
        assert_eq!(layout, stable);
    }
}

#[test]
fn pruning_both_branches_preserves_asymmetric_weights_and_tab_identity() {
    let mut layout = triple(Right);
    layout.reconcile(["a", "b", "c", "d"]);
    layout.group("d", "a", Right);
    let tree = &mut layout.tabs[0];
    tree.resize("a", "b", 0.6);
    tree.resize("a", "d", 0.75);
    tree.resize("b", "c", 0.25);
    let tab = layout.tab_id(layout.active().unwrap()).to_owned();
    layout.reconcile(["d", "c"]);
    share(layout.active().unwrap(), 1. / 3.);
    assert_eq!(layout.tab_id(layout.active().unwrap()), tab);
    assert_eq!(layout.focus, "d");
    layout.reconcile([]);
    assert!(layout.tabs.is_empty());
    assert!(layout.focus.is_empty());
}

#[test]
fn removing_a_row_only_adjusts_other_rows_and_closing_columns_keeps_their_height() {
    let mut layout = triple(Down);
    layout.reconcile(["a", "b", "c", "d", "e"]);
    layout.group("d", "c", Right);
    layout.group("e", "a", Right);
    layout.reconcile(["a", "c", "d", "e"]);
    share(layout.active().unwrap(), 2. / 3.);
    layout.reconcile(["a", "e", "d"]);
    share(layout.active().unwrap(), 2. / 3.);
    layout.reconcile(["a", "d"]);
    share(layout.active().unwrap(), 2. / 3.);
}

#[test]
fn collapsing_a_perpendicular_branch_keeps_its_outer_share() {
    let mut layout = triple(Right);
    layout.reconcile(["a", "b", "c", "d", "e"]);
    layout.group("d", "a", Down);
    layout.group("e", "d", Right);
    layout.reconcile(["b", "c", "d", "e"]);
    share(layout.active().unwrap(), 0.5);
    assert_eq!(layout.active().unwrap().splits().len(), 3);
}

#[test]
fn detaching_a_split_uses_the_same_proportions_as_a_remote_close() {
    let mut layout = triple(Right);
    layout.detach("b");
    share(&layout.tabs[0], 2. / 3.);
    assert_eq!(layout.focus, "b");
    assert_eq!(layout.tabs.len(), 2);
}

#[test]
fn resizing_with_a_floating_sibling_preserves_its_absolute_return_share() {
    let mut layout = triple(Right);
    assert!(layout.float("b"));
    share(&layout.docked().unwrap(), 2. / 3.);
    assert!(layout.resize_at("a", "c", 600., 1201.));
    share(&layout.docked().unwrap(), 0.5);
    assert!(layout.dock("b"));
    let tree = layout.active().unwrap();
    let size = Size {
        width: 1602.,
        height: 602.,
    };
    let widths = ["a", "b", "c"].map(|id| tree.leaf_size(id, size).unwrap().width.round());
    assert_eq!(widths, [600., 400., 600.]);
}

#[test]
fn resizing_a_nested_visible_row_never_donates_hidden_space_across_axes() {
    let mut layout = triple(Right);
    layout.reconcile(["a", "b", "c", "d", "e"]);
    layout.group("d", "c", Down);
    layout.group("e", "d", Down);
    assert!(layout.float("a"));
    assert!(layout.float("d"));
    assert!(layout.resize_at("c", "e", 500., 1001.));
    assert!(layout.dock("a"));
    assert!(layout.dock("d"));
    let size = Size {
        width: 2002.,
        height: 1602.,
    };
    let tree = layout.active().unwrap();
    assert_eq!(tree.leaf_size("a", size).unwrap().width.round(), 1000.);
    let heights = ["c", "d", "e"].map(|id| tree.leaf_size(id, size).unwrap().height.round());
    assert_eq!(heights, [600., 400., 600.]);
}
