use crate::layout::{Direction, Layout, LocalTab};
use crate::profile::Preferences;

#[test]
fn repeating_a_manual_split_never_writes_an_unreadable_profile() {
    let mut preferences = Preferences::default();
    let layout = preferences
        .servers
        .entry("Mac".into())
        .or_default()
        .layouts
        .entry("room".into())
        .or_default();
    layout.reconcile(["main"]);
    for _ in 0..super::MAX_SPLIT_DEPTH {
        let focused = layout.focus.clone();
        let pane = LocalTab::new("room");
        assert!(layout.can_split_pane(&focused));
        layout
            .add_local(&pane, Some((&focused, Direction::Right)), true)
            .unwrap();
        assert_eq!(layout.focus, pane.id);
    }
    let before = layout.clone();
    assert!(!layout.can_split_pane(&before.focus));
    assert!(layout.can_split_pane("main"));
    let pane = LocalTab::new("room");
    assert!(
        layout
            .add_local(&pane, Some((&before.focus, Direction::Down)), true)
            .is_err()
    );
    assert_eq!(*layout, before);
    layout.select("main");
    assert!(layout.can_split_pane("main"));
    assert!(!layout.can_split_pane(&before.focus));
    layout
        .add_local(&pane, Some(("main", Direction::Down)), true)
        .unwrap();
    let encoded = serde_json::to_vec(&preferences).unwrap();
    let restored: Preferences = serde_json::from_slice(&encoded).unwrap();
    assert_eq!(
        restored.servers["Mac"].layouts["room"],
        preferences.servers["Mac"].layouts["room"]
    );
    let layout = preferences
        .servers
        .get_mut("Mac")
        .unwrap()
        .layouts
        .get_mut("room")
        .unwrap();
    assert!(layout.tabs[0].split(&before.focus, "one-too-many", Direction::Left));
    let encoded = serde_json::to_vec(&preferences).unwrap();
    assert!(serde_json::from_slice::<Preferences>(&encoded).is_err());
}

#[test]
fn pane_actions_can_split_either_visible_leaf_but_not_hidden_or_floating_panes() {
    let mut layout = Layout::default();
    layout.reconcile(["main", "neighbor", "card", "other-tab"]);
    layout.group("neighbor", "main", Direction::Right);
    layout.group("card", "neighbor", Direction::Down);
    assert!(layout.float("card"));
    layout.select("main");
    assert!(layout.can_split_pane("main"));
    assert!(layout.can_split_pane("neighbor"));
    assert!(!layout.can_split_pane("other-tab"));
    assert!(!layout.can_split_pane("card"));
    assert!(!layout.can_split_pane("missing"));
}

#[test]
fn floating_focus_cycles_relative_to_the_first_of_three_docked_panes() {
    let mut layout = Layout::default();
    layout.reconcile(["one", "two", "three", "card"]);
    layout.group("two", "one", Direction::Right);
    layout.group("three", "two", Direction::Down);
    layout.group("card", "three", Direction::Down);
    assert!(layout.float("card"));
    let before = layout.tabs.clone();
    for (step, expected) in [(1, "two"), (-1, "three")] {
        layout.select("card");
        layout.cycle(step, true);
        assert_eq!(layout.focus, expected);
        assert!(layout.is_floating("card"));
        assert_eq!(layout.tabs, before);
    }
}

#[test]
fn cycling_leaves_the_floating_pane_focused_if_only_one_docked_pane_remains() {
    let mut layout = Layout::default();
    layout.reconcile(["one", "card"]);
    layout.group("card", "one", Direction::Right);
    assert!(layout.float("card"));
    layout.cycle(-1, true);
    assert_eq!(layout.focus, "card");
}

#[test]
fn narrow_manual_splits_fit_and_expand_without_relaxing_automatic_placement() {
    use crate::layout::floating::Size;
    let mut layout = Layout::default();
    layout.reconcile(["first"]);
    let small = Size {
        width: 480.,
        height: 330.,
    };
    assert!(!Direction::Right.can_split(small));
    assert!(!Direction::Down.can_split(small));
    let next = LocalTab::new("room");
    let bottom = LocalTab::new("room");
    layout
        .add_local(&next, Some(("first", Direction::Right)), true)
        .unwrap();
    layout
        .add_local(&bottom, Some((&next.id, Direction::Down)), true)
        .unwrap();
    let active = layout.active().unwrap();
    let narrow = active.leaf_size(&bottom.id, small).unwrap();
    assert!(!Direction::Right.can_split(narrow));
    assert!(!Direction::Down.can_split(narrow));
    assert!(layout.can_split_pane(&next.id));
    assert!(layout.can_split_pane(&bottom.id));
    let large = active
        .leaf_size(
            &bottom.id,
            Size {
                width: 1300.,
                height: 810.,
            },
        )
        .unwrap();
    assert_eq!(layout.focus, bottom.id);
    assert!(narrow.width > 0. && narrow.height > 0.);
    assert!(large.width > narrow.width && large.height > narrow.height);
    assert_eq!(active.leaf_size(&next.id, small).unwrap(), narrow);
}
