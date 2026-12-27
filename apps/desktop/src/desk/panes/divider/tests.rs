use super::*;
use crate::layout::{Direction::*, Layout};
use gpui::{CursorStyle, Position, point};

const AREA: Size = Size {
    width: 1025.,
    height: 769.,
};

fn pair(direction: Direction) -> (ServerState, Divider) {
    let mut layout = Layout::default();
    layout.reconcile(["a", "b"]);
    layout.group("b", "a", direction);
    let state = ServerState {
        selected: Some("project".into()),
        layouts: [("project".into(), layout)].into(),
        ..Default::default()
    };
    let divider = Divider {
        workspace: "project".into(),
        before: "a".into(),
        after: "b".into(),
        direction,
    };
    (state, divider)
}

fn leading(state: &ServerState, area: Size) -> Size {
    state.layouts["project"]
        .active()
        .unwrap()
        .split_sizes(area)
        .0
}

fn pointer(x: f32, y: f32) -> Point<Pixels> {
    point(px(x), px(y))
}

#[test]
fn grip_extends_six_points_past_each_edge_of_the_one_point_line() {
    let mut columns = hit_area(Right, 512.5);
    let grip = columns.style();
    assert_eq!(grip.position, Some(Position::Absolute));
    assert_eq!(grip.inset.left, Some(px(506.5).into()));
    assert_eq!(grip.size.width, Some(px(13.).into()));
    assert_eq!(grip.size.height, Some(relative(1.).into()));
    assert_eq!(grip.mouse_cursor, Some(CursorStyle::ResizeColumn));
    assert_eq!(line(Right).style().size.width, Some(px(1.).into()));

    let mut rows = hit_area(Down, 384.5);
    let grip = rows.style();
    assert_eq!(grip.position, Some(Position::Absolute));
    assert_eq!(grip.inset.top, Some(px(378.5).into()));
    assert_eq!(grip.size.height, Some(px(13.).into()));
    assert_eq!(grip.size.width, Some(relative(1.).into()));
    assert_eq!(grip.mouse_cursor, Some(CursorStyle::ResizeRow));
    assert_eq!(line(Down).style().size.height, Some(px(1.).into()));
}

#[test]
fn off_center_drags_follow_total_axis_motion_from_the_press_through_relayout() {
    for (direction, press, across, moved, expected) in [
        (
            Right,
            pointer(626.25, 300.),
            pointer(626.25, 360.),
            pointer(638.25, 415.),
            524.,
        ),
        (
            Down,
            pointer(300., 452.25),
            pointer(210., 452.25),
            pointer(185., 440.25),
            372.,
        ),
    ] {
        let (mut state, divider) = pair(direction);
        let initial = leading(&state, AREA);
        let length = direction.length(AREA);
        let mut drag = divider.press(direction.length(initial), press);
        assert!(!drag.resize(&mut state, across, length));
        assert_eq!(leading(&state, AREA), initial);
        assert!(!drag.finish());

        let mut drag = divider.press(direction.length(initial), press);
        assert!(drag.resize(&mut state, moved, length));
        assert_eq!(direction.length(leading(&state, AREA)), expected);
        assert!(!drag.resize(&mut state, moved, length));
        assert!(drag.resize(&mut state, press, length));
        assert_eq!(leading(&state, AREA), initial);
        assert_eq!(state.layouts["project"].focus, "b");
    }
}

#[test]
fn a_floored_divider_uses_its_displayed_edge_and_the_current_parent_length() {
    let (mut state, divider) = pair(Right);
    let narrow = Size {
        width: 801.,
        ..AREA
    };
    let wider = Size {
        width: 1001.,
        ..AREA
    };
    state.layouts.get_mut("project").unwrap().tabs[0].resize("a", "b", 0.1);
    let mut drag = divider.press(leading(&state, narrow).width, pointer(315., 40.));

    assert!(!drag.resize(&mut state, pointer(295., 40.), narrow.width));
    assert!(drag.resize(&mut state, pointer(335., 40.), narrow.width));
    assert_eq!(leading(&state, narrow).width, 340.);
    assert!(drag.resize(&mut state, pointer(495., 40.), narrow.width));
    assert_eq!(leading(&state, narrow).width, 480.);
    assert!(!drag.resize(&mut state, pointer(490., 40.), narrow.width));
    assert!(drag.resize(&mut state, pointer(495., 40.), wider.width));
    assert_eq!(leading(&state, wider).width, 500.);
}

#[test]
fn finishing_a_nested_drag_requests_one_save_and_leaves_the_other_column_focused() {
    let (mut state, _) = pair(Right);
    let layout = state.layouts.get_mut("project").unwrap();
    layout.group("c", "b", Down);
    layout.select("a");
    let divider = Divider {
        workspace: "project".into(),
        before: "b".into(),
        after: "c".into(),
        direction: Down,
    };
    let mut drag = divider.press(384., pointer(900., 379.));

    assert!(drag.resize(&mut state, pointer(900., 320.), AREA.height));
    assert!(drag.resize(&mut state, pointer(40., 180.), AREA.height));
    assert!(!drag.resize(&mut state, pointer(40., 160.), AREA.height));
    assert!(drag.finish());
    assert!(!drag.finish());
    assert!(!drag.resize(&mut state, pointer(900., 400.), AREA.height));

    let layout = &state.layouts["project"];
    let tree = layout.active().unwrap();
    assert_eq!(layout.focus, "a");
    assert_eq!(tree.leaf_size("a", AREA).unwrap().height, 769.);
    assert_eq!(tree.leaf_size("b", AREA).unwrap().height, 280.);
    assert_eq!(tree.leaf_size("c", AREA).unwrap().height, 488.);
}

#[test]
fn switching_workspaces_interrupts_a_drag_even_when_pane_ids_match() {
    let (mut state, divider) = pair(Down);
    let mut drag = divider.press(384., pointer(20., 389.));
    state
        .layouts
        .insert("other".into(), state.layouts["project"].clone());
    state.selected = Some("other".into());
    let original = state.layouts.clone();

    assert!(!drag.resize(&mut state, pointer(20., 420.), AREA.height));
    assert!(!drag.finish());
    assert_eq!(state.layouts, original);
}

#[test]
fn assistive_adjustments_move_sixteen_points_and_cannot_redirect_to_another_workspace() {
    for axis in [Right, Down] {
        let (mut state, divider) = pair(axis);
        let length = axis.length(AREA);
        let offset = axis.length(leading(&state, AREA));
        assert!(divider.apply(&mut state, offset + STEP, length));
        let tolerance = f32::EPSILON * length;
        assert!((axis.length(leading(&state, AREA)) - (offset + STEP)).abs() <= tolerance);
        assert!(divider.apply(&mut state, offset, length));
        let restored = axis.length(leading(&state, AREA));
        assert!((restored - offset).abs() <= tolerance);
        state.selected = Some("different".into());
        assert!(!divider.apply(&mut state, offset - STEP, length));
        assert_eq!(axis.length(leading(&state, AREA)), restored);
    }
}
