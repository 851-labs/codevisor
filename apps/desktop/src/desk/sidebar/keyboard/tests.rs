use super::*;

#[test]
fn arrows_skip_sibling_actions_and_stop_at_visible_edges() {
    assert_eq!(movement("up", 0, 4, false), Some(0));
    assert_eq!(movement("up", 3, 4, false), Some(2));
    assert_eq!(movement("down", 2, 4, false), Some(3));
    assert_eq!(movement("down", 3, 4, false), Some(3));
    assert_eq!(movement("end", 0, 4, false), Some(3));
    assert_eq!(movement("home", 2, 4, false), Some(0));
    assert_eq!(movement("down", 3, 2, false), None);
    assert_eq!(movement("end", 0, 0, false), None);
}

#[test]
fn activation_and_modified_shortcuts_stay_with_the_focused_control() {
    for key in ["up", "down", "home", "end"] {
        assert_eq!(movement(key, 1, 3, true), None);
    }
    for key in ["tab", "enter", "space", "x", "backspace"] {
        assert_eq!(movement(key, 1, 3, false), None);
    }
}

#[test]
fn tab_enters_the_selected_workspace_or_first_group_only_once() {
    let stops = |current: Option<usize>, selected: Option<usize>| {
        (0..6)
            .filter(|&index| {
                tab_stop(
                    index,
                    1,
                    current.is_some_and(|x| x > 1),
                    current == Some(index),
                    selected.filter(|&x| x > 1).unwrap_or(2) == index,
                )
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(stops(None, Some(4)), vec![0, 1, 4]);
    assert_eq!(stops(None, None), vec![0, 1, 2]);
    assert_eq!(stops(None, Some(1)), vec![0, 1, 2]);
    assert_eq!(stops(Some(3), Some(4)), vec![0, 1, 3]);
    assert_eq!(stops(Some(0), Some(4)), vec![0, 1, 4]);
    assert_eq!(stops(Some(1), Some(4)), vec![0, 1, 4]);
    assert!(tab_stop(0, 0, false, false, false));
    assert!(tab_stop(1, 0, false, false, true));
}

#[test]
fn moving_focus_out_of_view_scrolls_once_and_leaves_manual_scrolling_alone() {
    assert!(reveal(None, Some(12)));
    assert!(reveal(Some(4), Some(12)));
    assert!(!reveal(Some(12), Some(12)));
    assert!(!reveal(Some(12), None));
}

#[test]
fn right_and_left_reach_each_row_action_and_stop_at_the_edges() {
    let path = |key: &str, count: usize| {
        (0..=count)
            .map(|index| horizontal(key, index, count, false))
            .collect::<Vec<_>>()
    };
    assert_eq!(
        path("right", 4),
        [Some(1), Some(2), Some(3), Some(4), Some(4)]
    );
    assert_eq!(
        path("left", 4),
        [Some(0), Some(0), Some(1), Some(2), Some(3)]
    );
    assert_eq!(path("right", 1), [Some(1), Some(1)]);
    assert_eq!(horizontal("right", 0, 0, false), None);
    assert_eq!(horizontal("left", 1, 0, false), None);
    assert_eq!(horizontal("right", 1, 3, true), None);
    assert_eq!(horizontal("down", 1, 3, false), None);
}

#[test]
fn hover_tint_only_applies_to_available_unselected_workspace_rows() {
    for key in [
        Key::NewChat,
        Key::Saved("server".into(), "workspace".into()),
    ] {
        assert!(key.hover_tint(true, false));
        assert!(!key.hover_tint(false, false));
        assert!(!key.hover_tint(true, true));
    }
    assert!(!Key::Server.hover_tint(true, false));
    assert!(!Key::More.hover_tint(true, false));
}
