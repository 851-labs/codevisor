use super::*;
use Motion::*;
use gpui::{CursorStyle, Position};

#[test]
fn resizing_through_the_two_thresholds_leaves_an_independent_margin_for_each_column() {
    let mut panels = Panels::new(1280.);
    assert!(!panels.update(960.));
    assert!(panels.update(959.));
    assert!(panels.docks(Sidebar));
    assert!(!panels.docks(Inspector));
    assert!(!panels.update(720.));
    assert!(panels.update(719.));
    assert!(!panels.docks(Sidebar));
    assert!(!panels.update(760.));
    assert!(panels.update(761.));
    assert!(panels.docks(Sidebar));
    assert!(!panels.update(1000.));
    assert!(panels.update(1001.));
    assert_eq!(panels, Panels::new(1280.));
    for invalid in [0., -1., f32::NAN, f32::INFINITY] {
        assert!(!panels.update(invalid));
    }
}

#[test]
fn first_launch_keeps_both_panels_out_of_the_new_chat() {
    let mut state = ServerState::default();
    let mut panels = Panels::new(1280.);
    assert!(!panels.visible(Sidebar, &state));
    assert!(!panels.visible(Inspector, &state));
    panels.update(600.);
    panels.set(Sidebar, true, &mut state);
    assert!(panels.visible(Sidebar, &state));
    panels.update(1280.);
    assert!(!panels.visible(Sidebar, &state));
}

#[test]
fn only_one_drawer_opens_and_narrow_windows_keep_docked_preferences() {
    let mut state = ServerState {
        sidebar: true,
        ..Default::default()
    };
    let mut panels = Panels::new(540.);
    assert!(!panels.visible(Sidebar, &state));
    panels.set(Sidebar, true, &mut state);
    assert!(panels.visible(Sidebar, &state));
    panels.set(Inspector, true, &mut state);
    assert!(!panels.visible(Sidebar, &state));
    panels.set(Sidebar, false, &mut state);
    assert!(panels.visible(Inspector, &state));
    assert!(state.sidebar);
    assert!(!state.inspector);
    assert!(panels.update(900.));
    assert!(panels.visible(Sidebar, &state));
    assert!(panels.visible(Inspector, &state));
    panels.set(Sidebar, false, &mut state);
    panels.update(1200.);
    assert_eq!(panels.drawer, None);
    assert!(!panels.visible(Inspector, &state));
    assert!(!panels.visible(Sidebar, &state));
    assert!(!state.sidebar);
}

#[test]
fn dragging_columns_clamps_to_the_native_limits_and_skips_unchanged_widths() {
    let mut state = ServerState::default();
    assert_eq!(Sidebar.width(&state), 270.);
    assert_eq!(Inspector.width(&state), 260.);
    assert!(!Sidebar.resize(&mut state, f32::NAN));
    assert!(Sidebar.resize(&mut state, 25.));
    assert_eq!(Sidebar.width(&state), 260.);
    assert!(!Sidebar.resize(&mut state, 251.));
    assert!(Sidebar.resize(&mut state, 400.));
    assert_eq!(Sidebar.width(&state), 360.);
    assert!(Inspector.resize(&mut state, 500.));
    assert_eq!(Inspector.width(&state), 400.);
    assert!(Inspector.resize(&mut state, 202.));
    assert_eq!(Inspector.width(&state), 220.);
    assert!(Inspector.resize(&mut state, 300.2));
    assert!(!Inspector.resize(&mut state, 300.1));
}

#[test]
fn grips_straddle_the_displayed_edges_from_opposite_sides() {
    let mut left = Sidebar.grip(270.);
    let mut right = Inspector.grip(300.);
    assert_eq!(left.style().inset.left, Some(px(268.).into()));
    assert_eq!(right.style().inset.right, Some(px(298.).into()));
    for grip in [left.style(), right.style()] {
        assert_eq!(grip.position, Some(Position::Absolute));
        assert_eq!(grip.size.width, Some(px(5.).into()));
        assert_eq!(grip.inset.top, Some(px(52.).into()));
        assert_eq!(grip.mouse_cursor, Some(CursorStyle::ResizeColumn));
    }
}

fn column_for(side: Side) -> Column {
    Column {
        side,
        profile: EntityId::from(1),
        view: EntityId::from(2),
        limit: side.bounds().1 as u16,
    }
}

fn start_drag(side: Side, x: f32) -> (ServerState, Drag) {
    let state = ServerState {
        sidebar: true,
        inspector: true,
        ..Default::default()
    };
    let mut drag = Drag::new(column_for(side));
    drag.press(side.width(&state), px(x));
    (state, drag)
}

#[test]
fn either_grip_edge_keeps_the_first_motion_and_tracks_total_travel() {
    for (side, edge, first, second) in [(Sidebar, 370., 275., 284.), (Inspector, 940., 255., 246.)]
    {
        for x in [edge - 2., edge + 2.] {
            let (mut state, mut drag) = start_drag(side, x);
            let target = Some(drag.column);
            assert_eq!(drag.resize(target, &mut state, px(x + 5.)), Resized);
            assert_eq!(side.width(&state), first);
            assert_eq!(drag.resize(target, &mut state, px(x + 5.2)), Unchanged);
            assert_eq!(drag.resize(target, &mut state, px(x + 14.)), Resized);
            assert_eq!(side.width(&state), second);
            assert!(drag.finish(drag.column.profile, &state, None));
            assert!(!drag.finish(drag.column.profile, &state, None));
            assert_eq!(drag.resize(target, &mut state, px(x)), Interrupted);
            assert_eq!(side.width(&state), second);
        }
    }
}

#[test]
fn reversing_after_overshoot_keeps_the_press_anchor_and_returning_home_skips_the_save() {
    for (side, bound, x, back) in [(Sidebar, 360., 580., 350.), (Inspector, 220., 520., 240.)] {
        let (mut state, mut drag) = start_drag(side, 500.);
        let target = Some(drag.column);
        assert_eq!(drag.resize(target, &mut state, px(800.)), Resized);
        assert_eq!(drag.resize(target, &mut state, px(700.)), Unchanged);
        assert_eq!(side.width(&state), bound);
        assert_eq!(drag.resize(target, &mut state, px(x)), Resized);
        assert_eq!(side.width(&state), back);
        assert_eq!(drag.resize(target, &mut state, px(500.)), Resized);
        assert!(!drag.finish(drag.column.profile, &state, None));
    }
}

#[test]
fn a_clamped_or_invalid_drag_with_no_visible_change_never_requests_a_save() {
    let mut state = ServerState {
        sidebar_width: 448.,
        ..Default::default()
    };
    let mut drag = Drag::new(column_for(Sidebar));
    drag.press(Sidebar.width(&state), px(355.));
    for x in [355., 390., f32::NAN, f32::INFINITY] {
        assert_eq!(drag.resize(Some(drag.column), &mut state, px(x)), Unchanged);
    }
    assert_eq!(state.sidebar_width, 448.);
    assert!(!drag.finish(drag.column.profile, &state, None));
}

#[test]
fn only_uncovered_docked_columns_can_be_resized() {
    let mut panels = Panels::new(1080.);
    let mut state = ServerState::default();
    assert!(!panels.can_resize(Sidebar, &state));
    panels.set(Sidebar, true, &mut state);
    panels.set(Inspector, true, &mut state);
    assert!(panels.can_resize(Sidebar, &state));
    assert!(panels.can_resize(Inspector, &state));
    panels.update(959.);
    assert!(!panels.can_resize(Inspector, &state));
    panels.set(Inspector, true, &mut state);
    assert!(!panels.can_resize(Inspector, &state));
    assert!(!panels.can_resize(Sidebar, &state));
}

#[test]
fn hidden_or_replaced_columns_interrupt_and_save_the_last_valid_change_once() {
    let column = column_for(Inspector);
    for target in [
        None,
        Some(Column {
            side: Sidebar,
            ..column
        }),
        Some(Column {
            view: EntityId::from(3),
            ..column
        }),
        Some(Column {
            profile: EntityId::from(4),
            ..column
        }),
    ] {
        let (mut state, mut drag) = start_drag(Inspector, 940.);
        assert_eq!(drag.resize(Some(column), &mut state, px(920.)), Resized);
        assert_eq!(drag.resize(target, &mut state, px(870.)), Interrupted);
        assert_eq!(state.inspector_width, 280.);
        assert_eq!(state.sidebar_width, 270.);
        assert!(drag.finish(column.profile, &state, None));
        assert!(!drag.finish(column.profile, &state, None));
    }
}

#[test]
fn release_skips_an_already_saved_width_or_a_different_profile() {
    let column = column_for(Sidebar);
    for (profile, already_saved) in [(column.profile, true), (EntityId::from(4), false)] {
        let (mut state, mut drag) = start_drag(Sidebar, 265.);
        assert_eq!(drag.resize(Some(column), &mut state, px(280.)), Resized);
        let saved = already_saved.then_some(&state);
        assert!(!drag.finish(profile, &state, saved));
    }
}

#[test]
fn a_replaced_width_is_neither_overwritten_nor_persisted_by_the_drag() {
    let (mut state, mut drag) = start_drag(Sidebar, 265.);
    let target = Some(drag.column);
    assert_eq!(drag.resize(target, &mut state, px(280.)), Resized);
    state.sidebar_width = 320.;
    assert_eq!(drag.resize(target, &mut state, px(310.)), Interrupted);
    assert_eq!(state.sidebar_width, 320.);
    assert!(!drag.finish(drag.column.profile, &state, None));
}

#[test]
fn the_inspector_reserves_a_readable_center_without_replacing_the_saved_width() {
    let (mut state, mut drag) = start_drag(Inspector, 680.);
    state.sidebar_width = 360.;
    state.inspector_width = 400.;
    let panels = Panels::new(960.);
    let limit = |state: &ServerState, viewport| panels.limit(Inspector, state, viewport);
    assert_eq!(limit(&state, 960.), 280);
    assert_eq!(limit(&state, 960.5), 280);
    assert_eq!(limit(&state, 1280.), 400);
    drag.column.limit = limit(&state, 960.);
    let target = Some(drag.column);
    drag.press(Inspector.width(&state), px(680.));
    assert_eq!(drag.resize(target, &mut state, px(660.)), Unchanged);
    assert_eq!(Inspector.width(&state), 400.);
    assert_eq!(drag.resize(target, &mut state, px(692.)), Resized);
    assert_eq!(Inspector.width(&state), 268.);
    assert_eq!(drag.resize(target, &mut state, px(680.)), Resized);
    assert_eq!(Inspector.width(&state), 400.);
    assert!(!drag.finish(drag.column.profile, &state, None));
    state.sidebar = false;
    assert_eq!(limit(&state, 960.), 400);
}

#[test]
fn changing_the_space_available_to_an_inspector_ends_its_drag() {
    let (mut state, mut drag) = start_drag(Inspector, 800.);
    let mut narrower = drag.column;
    narrower.limit = 300;
    assert_eq!(
        drag.resize(Some(narrower), &mut state, px(780.)),
        Interrupted
    );
    assert_eq!(Inspector.width(&state), 260.);
    assert!(!drag.finish(drag.column.profile, &state, None));
}
