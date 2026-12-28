use super::*;

fn frame(y: f32, height: f32) -> Bounds<Pixels> {
    Bounds::new(point(px(10.), px(y)), size(px(250.), px(height)))
}

fn pointer(y: f32) -> Point<Pixels> {
    point(px(90.), px(y))
}

fn target(slots: &[Slot], current: usize, y: f32) -> Option<(usize, bool)> {
    destination(slots, current, pointer(y), 0).map(|d| (d.anchor, d.after))
}

#[test]
fn the_lift_tracks_vertical_distance_from_the_press_and_keeps_its_column() {
    let lift = Lift::new(
        frame(50., 42.),
        point(px(250.), px(86.)),
        point(px(240.), px(41.)),
    );
    assert_eq!(lift.bounds(pointer(96.)), frame(60., 42.));
    assert_eq!(lift.bounds(pointer(72.)), frame(36., 42.));
    let mouse = point(px(200.), px(109.));
    let origin = mouse - point(px(240.), px(41.));
    assert_eq!(origin + lift.offset(mouse), frame(73., 42.).origin);
}

#[test]
fn a_header_drag_crosses_an_expanded_group_at_the_midpoint_of_all_its_rows() {
    let slots = [
        Slot::row(frame(0., 32.)),
        Slot::row(frame(33., 242.)),
        Slot::row(frame(276., 32.)),
    ];
    assert_eq!(target(&slots, 0, 154.), None);
    assert_eq!(target(&slots, 0, 155.), Some((1, true)));
    let drop = destination(&slots, 0, pointer(155.), 0).unwrap();
    assert_eq!(drop.cue, Cue::Line(frame(275.5, 0.)));
    assert_eq!(target(&slots, 0, 312.), Some((2, true)));
    assert_eq!(target(&slots, 2, 10.), Some((0, false)));
    assert_eq!(target(&slots, 2, 154.), Some((0, true)));
}

#[test]
fn changing_sections_by_header_has_no_insertion_line_or_extra_membership_write() {
    let mut slots = [
        Slot::row(frame(0., 32.)),
        Slot::row(frame(33., 80.)),
        Slot::row(frame(114., 32.)),
        Slot::row(frame(147., 45.)),
    ];
    slots[2].header = true;
    let drop = destination(&slots, 1, pointer(120.), 1).unwrap();
    assert_eq!(
        (drop.anchor, drop.after, drop.cue),
        (2, false, Cue::Header(frame(114., 32.)))
    );
    assert!(destination(&slots, 1, pointer(10.), 1).is_none());
    let top = destination(&slots, 1, pointer(151.), 1).unwrap();
    assert_eq!((top.anchor, top.after), (3, false));
    assert_eq!(top.cue, Cue::Line(frame(146.5, 0.)));
}

#[test]
fn insertion_markers_use_neighbor_spans_and_preserve_the_next_indent() {
    let mut right = frame(240., 50.);
    right.origin.x += px(8.);
    right.size.width -= px(8.);
    let slots = [
        Slot::row(frame(41., 45.)),
        Slot::row(frame(87., 152.)),
        Slot::row(right),
    ];
    let drop = |i, y| destination(&slots, i, pointer(y), 0).unwrap().cue;
    assert_eq!(drop(2, 38.), Cue::Line(frame(40., 0.)));
    assert_eq!(
        drop(0, 241.),
        Cue::Line(Bounds::new(
            point(px(18.), px(239.5)),
            size(px(242.), px(0.))
        ))
    );
    assert_eq!(
        drop(0, 268.),
        Cue::Line(Bounds::new(
            point(px(18.), px(291.)),
            size(px(242.), px(0.))
        ))
    );
}

#[test]
fn the_first_insertion_guard_keeps_a_root_below_its_first_heading() {
    let mut slots = [
        Slot::row(frame(1., 32.)),
        Slot::row(frame(35., 42.)),
        Slot::row(frame(78., 28.)),
    ];
    slots[0].header = true;
    let drop = destination(&slots, 2, pointer(-5.), 1).unwrap();
    assert_eq!((drop.anchor, drop.after), (1, false));
    assert_eq!(drop.cue, Cue::Line(frame(34., 0.)));
    assert!(destination(&slots, 9, pointer(50.), 1).is_none());
    assert!(destination(&slots[1..2], 0, pointer(50.), 1).is_none());
}

#[test]
fn only_the_released_destination_counts_and_equal_indices_are_inert() {
    let slots = [
        Slot::row(frame(0., 40.)),
        Slot::row(frame(41., 40.)),
        Slot::row(frame(82., 40.)),
    ];
    assert_eq!(target(&slots, 1, 20.), Some((0, false)));
    assert_eq!(target(&slots, 1, 21.), None);
    assert_eq!(target(&slots, 1, 102.), None);
    assert_eq!(target(&slots, 1, 103.), Some((2, true)));
}
