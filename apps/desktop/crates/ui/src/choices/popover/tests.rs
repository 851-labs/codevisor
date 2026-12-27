use super::*;

#[test]
fn the_popover_arrow_shares_the_existing_gap_with_the_trigger() {
    assert_eq!(tip_gap(px(13.), GAP), px(7.125));
    assert_eq!(tip_gap(px(16.), GAP), px(6.));
    assert_eq!(tip_gap(px(40.), GAP), px(0.));
}

#[test]
fn new_chat_centers_below_the_chip_and_leaves_the_window_margin() {
    let placement = Placement::new(px(820.), px(394.)..px(420.), None, GAP);

    assert_eq!(placement.anchor, Anchor::TopCenter);
    assert_eq!(placement.available_height, px(380.));
    assert_eq!(px(420.) + GAP + placement.available_height, px(812.));
}

#[test]
fn a_longer_draft_flips_above_when_the_lower_side_becomes_cramped() {
    let viewport = px(820.);
    let open = Placement::new(viewport, px(410.)..px(436.), None, GAP);
    let expanded = Placement::new(viewport, px(502.)..px(528.), None, GAP);

    assert_eq!(open.anchor, Anchor::TopCenter);
    assert_eq!(expanded.anchor, Anchor::BottomCenter);
    assert_eq!(expanded.available_height, px(482.));
}

#[test]
fn compact_windows_keep_the_roomier_side_and_break_ties_below() {
    for (top, bottom, anchor, height) in [
        (240., 266., Anchor::TopCenter, 314.),
        (287., 313., Anchor::TopCenter, 267.),
        (334., 360., Anchor::BottomCenter, 314.),
        (556., 582., Anchor::BottomCenter, 536.),
    ] {
        let placement = Placement::new(px(600.), px(top)..px(bottom), None, GAP);
        assert_eq!(placement.anchor, anchor, "trigger {top}..{bottom}");
        assert_eq!(
            placement.available_height,
            px(height),
            "trigger {top}..{bottom}"
        );
    }
}

#[test]
fn a_resize_cannot_allocate_more_than_the_new_viewport_before_remeasurement() {
    let placement = Placement::new(px(300.), px(394.)..px(420.), None, GAP);

    assert_eq!(placement.anchor, Anchor::BottomCenter);
    assert_eq!(placement.available_height, px(284.));
}

#[test]
fn a_short_project_menu_can_open_below_even_when_the_maximum_would_not_fit() {
    let below = Placement::new(px(820.), px(441.)..px(467.), Some(px(290.)), px(13.));
    assert_eq!(below.anchor, Anchor::TopCenter);
    assert_eq!(below.available_height, px(332.));
    let above = Placement::new(px(820.), px(441.)..px(467.), Some(px(358.)), px(13.));
    assert_eq!(above.anchor, Anchor::BottomCenter);
    assert_eq!(above.available_height, px(420.));
}
