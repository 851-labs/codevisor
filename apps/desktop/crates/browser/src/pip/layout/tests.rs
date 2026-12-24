use super::*;

#[test]
fn a_user_sized_preview_preserves_area_when_the_browser_rotates() {
    let mut placement = Placement {
        area: size(px(1200.), px(900.)),
        ..Default::default()
    };
    let landscape = Content::Preview(1.6);
    placement.drag(
        landscape,
        Handle::Resize(1, 0),
        placement.frame(landscape),
        point(px(80.), px(0.)),
        Duration::ZERO,
    );
    assert_eq!(placement.frame(landscape).size, size(px(400.), px(250.)));
    assert!(placement.finish_drag(Duration::ZERO));
    let portrait = Content::Preview(0.625);
    assert_eq!(placement.frame(portrait).size, size(px(250.), px(400.)));
    placement.choosing = true;
    placement.snap(true, true);
    assert_eq!(placement.frame(portrait).origin, point(px(0.), px(500.)));
    assert!(!placement.choosing);
    placement.reset_size(portrait);
    assert_eq!(placement.frame(portrait).size.width, px(162.5));
}

#[test]
fn previews_preserve_the_frame_aspect_when_the_host_constrains_either_side() {
    let mut placement = Placement {
        area: size(px(1200.), px(900.)),
        ..Default::default()
    };
    assert_eq!(
        placement.frame(Content::Preview(2.)).size,
        size(px(320.), px(160.))
    );
    assert_eq!(
        placement.frame(Content::Preview(0.5)).size,
        size(px(130.), px(260.))
    );
    placement.area = size(px(500.), px(100.));
    assert_eq!(
        placement.frame(Content::Preview(2.)).size,
        size(px(200.), px(100.))
    );
}

#[test]
fn corners_use_the_larger_axis_and_cancel_restores_the_settled_size() {
    let mut placement = Placement {
        area: size(px(1000.), px(800.)),
        ..Default::default()
    };
    let content = Content::Preview(2.);
    let start = placement.frame(content);
    for (handle, delta, width) in [
        (Handle::Resize(-1, -1), point(px(10.), px(-50.)), 420.),
        (Handle::Resize(1, 1), point(px(80.), px(-25.)), 400.),
        (Handle::Resize(0, 1), point(px(200.), px(-20.)), 280.),
    ] {
        placement.drag(content, handle, start, delta, Duration::ZERO);
        assert_eq!(
            placement.frame(content).size,
            size(px(width), px(width / 2.))
        );
        placement.cancel_drag();
        assert_eq!(placement.frame(content), start);
        assert!(!placement.custom_size(content));
    }
}

#[test]
fn the_card_fits_small_hosts_and_snaps_after_dragging() {
    let mut placement = Placement {
        area: size(px(900.), px(600.)),
        ..Default::default()
    };
    let frame = placement.frame(Content::Plugin(240));
    assert_eq!(frame.origin, point(px(540.), px(0.)));
    placement.drag(
        Content::Plugin(240),
        Handle::Move,
        frame,
        point(px(-490.), px(310.)),
        Duration::ZERO,
    );
    assert_eq!(
        placement.frame(Content::Plugin(240)).origin,
        point(px(50.), px(310.))
    );
    assert!(placement.finish_drag(Duration::ZERO));
    assert_eq!(
        placement.frame(Content::Plugin(240)).origin,
        point(px(0.), px(334.))
    );
    placement.area = size(px(180.), px(50.));
    assert_eq!(
        placement.frame(Content::Plugin(240)),
        Bounds::new(Point::default(), placement.area)
    );
}

#[test]
fn both_edges_resize_within_the_swift_width_limits_and_reset_to_default() {
    let mut placement = Placement {
        area: size(px(900.), px(600.)),
        ..Default::default()
    };
    let frame = placement.frame(Content::Plugin(50));
    assert_eq!(frame.size.height, px(80. + HEADER));
    placement.drag(
        Content::Plugin(240),
        Handle::Resize(-1, 0),
        frame,
        point(px(-400.), px(0.)),
        Duration::ZERO,
    );
    assert_eq!(placement.frame(Content::Plugin(240)).size.width, px(540.));
    placement.drag(
        Content::Plugin(240),
        Handle::Resize(1, 0),
        frame,
        point(px(-180.), px(0.)),
        Duration::ZERO,
    );
    assert_eq!(
        placement.frame(Content::Plugin(240)).size.width,
        px(MIN_PLUGIN_WIDTH)
    );
    assert!(placement.finish_drag(Duration::ZERO));
    placement.reset_size(Content::Plugin(240));
    assert_eq!(placement.frame(Content::Plugin(240)).size.width, px(360.));
}

#[test]
fn a_flick_projects_the_snap_but_holding_before_release_uses_the_current_corner() {
    for (release, left) in [(20, true), (600, false)] {
        let mut placement = Placement {
            area: size(px(1000.), px(800.)),
            ..Default::default()
        };
        let content = Content::Preview(1.6);
        let frame = placement.frame(content);
        for (time, dx) in [(10, -160.), (20, -240.)] {
            placement.drag(
                content,
                Handle::Move,
                frame,
                point(px(dx), px(0.)),
                Duration::from_millis(time),
            );
        }
        assert!(placement.finish_drag(Duration::from_millis(release)));
        assert_eq!(placement.corner(), (left, false));
    }
}
