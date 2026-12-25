use crate::layout::{Direction::*, Layout, floating::Size};

fn size(width: f32, height: f32) -> Size {
    Size { width, height }
}

fn pair() -> Layout {
    let mut layout = Layout::default();
    layout.reconcile(["chat", "file", "other"]);
    layout.group("file", "chat", Right);
    layout
}

#[test]
fn a_swap_fits_after_removing_the_dragged_pane_and_preserves_tab_identity() {
    let mut layout = pair();
    let area = size(1000., 700.);
    let id = layout.tab_id(layout.active().unwrap()).to_owned();
    let other = layout.tabs[1].clone();
    assert!(!Right.can_split(layout.active().unwrap().leaf_size("file", area).unwrap()));
    let plan = layout
        .split_drop("chat", "file", area, [0.92, 0.5])
        .unwrap();
    assert_eq!(plan.edge, Right);
    assert!(plan.apply(&mut layout, "chat", area));
    assert_eq!(layout.focus, "chat");
    assert_eq!(layout.active().unwrap().first(), "file");
    assert_eq!(layout.tab_id(layout.active().unwrap()), id);
    assert_eq!(layout.tabs[1], other);
}

#[test]
fn a_noop_falls_through_to_the_next_nearest_valid_edge() {
    let layout = pair();
    let area = size(1000., 700.);
    for (point, expected) in [
        ([0.02, 0.31], Up),
        ([0.02, 0.92], Down),
        ([0.5, 0.5], Right),
    ] {
        assert_eq!(
            layout.split_drop("chat", "file", area, point).unwrap().edge,
            expected
        );
    }
}

#[test]
fn tiny_existing_splits_allow_a_swap_but_cannot_shrink_further() {
    let layout = pair();
    let area = size(410., 375.);
    let drop = layout
        .split_drop("file", "chat", area, [0.2, 0.05])
        .unwrap();
    assert_eq!(drop.edge, Left);
}

#[test]
fn nested_layouts_check_the_minimum_height_and_width_of_every_pane() {
    let mut layout = pair();
    layout.group("other", "file", Down);
    let area = size(930., 610.);
    let drop = layout
        .split_drop("other", "chat", area, [0.05, 0.7])
        .unwrap();
    assert_eq!(drop.edge, Down);
    assert!(
        layout
            .split_drop("other", "chat", size(930., 530.), [0.05, 0.7])
            .is_some()
    );
    assert!(
        layout
            .split_drop("chat", "other", area, [0.03, 0.54])
            .is_some()
    );
}

#[test]
fn moves_reject_cross_tab_invisible_or_stale_sources_and_targets() {
    let mut layout = pair();
    let area = size(1000., 700.);
    let point = [0.92, 0.48];
    for (a, b) in [
        ("chat", "other"),
        ("other", "chat"),
        ("chat", "chat"),
        ("gone", "file"),
        ("chat", "gone"),
    ] {
        assert!(layout.split_drop(a, b, area, point).is_none());
    }
    let plan = || layout.split_drop("chat", "file", area, point).unwrap();
    let mut changed = layout.clone();
    assert!(!plan().apply(&mut changed, "file", area));
    assert!(!plan().apply(&mut changed, "chat", size(910., 660.)));
    assert_eq!(changed, layout);
    changed.group("other", "chat", Down);
    let unchanged = changed.clone();
    assert!(!plan().apply(&mut changed, "chat", area));
    assert_eq!(changed, unchanged);
    let stale = plan();
    assert!(layout.float("file"));
    assert!(layout.split_drop("chat", "file", area, point).is_none());
    assert!(!stale.apply(&mut layout, "chat", area));
}

#[test]
fn invalid_geometry_and_outside_positions_have_no_preview() {
    let layout = pair();
    for area in [
        size(0., 500.),
        size(900., -1.),
        size(f32::INFINITY, 700.),
        size(700., f32::NAN),
    ] {
        assert!(
            layout
                .split_drop("chat", "file", area, [0.9, 0.7])
                .is_none()
        );
    }
    for location in [[f32::NAN, 0.7], [-0.2, 0.7], [0.7, 1.5]] {
        assert!(
            layout
                .split_drop("chat", "file", size(900., 700.), location)
                .is_none()
        );
    }
}

#[test]
fn no_edge_is_offered_when_both_directions_would_squeeze_a_nested_target() {
    let mut layout = pair();
    layout.group("other", "file", Down);
    layout.group("local", "chat", Up);
    assert!(
        layout
            .split_drop("local", "other", size(930., 610.), [0.1, 0.8])
            .is_none()
    );
}

#[test]
fn floating_cards_take_no_canvas_space_and_keep_their_original_placement() {
    let mut layout = pair();
    layout.group("other", "chat", Down);
    assert!(layout.float("other"));
    let area = size(930., 610.);
    let plan = layout
        .split_drop("file", "chat", area, [0.05, 0.7])
        .unwrap();
    assert_eq!(plan.edge, Left);
    assert!(plan.apply(&mut layout, "file", area));
    assert!(layout.is_floating("other"));
    assert_eq!(layout.docked().unwrap().first(), "file");
    assert!(layout.dock("other"));
    assert!(layout.active().unwrap().contains("other"));
}

#[test]
fn a_drop_chooses_the_nearest_edge_in_normalized_pane_coordinates() {
    let layout = pair();
    let area = size(1000., 700.);
    for (source, target, point, expected) in [
        ("file", "chat", [0.1, 0.3], Left),
        ("chat", "file", [0.8, 0.5], Right),
        ("chat", "file", [0.7, 0.2], Up),
        ("file", "chat", [0.85, 0.91], Down),
    ] {
        assert_eq!(
            layout.split_drop(source, target, area, point).unwrap().edge,
            expected
        );
    }
}

#[test]
fn a_stationary_pointer_tracks_the_new_target_after_resize() {
    let layout = pair();
    let area = size(1000., 700.);
    let plan = layout
        .split_drop("chat", "file", area, [0.95, 0.5])
        .unwrap();
    assert_eq!(plan.edge, Right);
    let wider = size(1600., 700.);
    let next = plan.resized(&layout, wider, [975., 330.]).unwrap();
    assert_eq!(next.edge, Up);
    let mut current = layout.clone();
    assert!(next.apply(&mut current, "chat", wider));
    assert!(plan.resized(&layout, wider, [600., 330.]).is_none());
    assert!(plan.resized(&layout, wider, [799.9, 330.]).is_none());
    assert!(plan.resized(&layout, wider, [1630., 330.]).is_none());
    assert!(plan.resized(&current, wider, [975., 330.]).is_none());
}

#[test]
fn a_resize_measures_the_visible_panes_including_the_divider() {
    let mut layout = pair();
    layout.group("other", "file", Down);
    let plan = layout
        .split_drop("chat", "file", size(1000., 700.), [0.95, 0.5])
        .unwrap();
    let next = plan
        .resized(&layout, size(980., 1200.), [620., 1102.])
        .unwrap();
    assert_eq!(next.target, "other");
    assert_eq!(next.edge, Down);
}
