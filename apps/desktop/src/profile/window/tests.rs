use super::{Placement, restore};
use crate::profile::Preferences;
use gpui::{Bounds, Pixels, WindowBounds, point, px, size};
use uuid::Uuid;

fn rect(x: f32, y: f32, w: f32, h: f32) -> Bounds<Pixels> {
    Bounds::new(point(px(x), px(y)), size(px(w), px(h)))
}
fn saved() -> Placement {
    Placement {
        display: Some(Uuid::from_u128(9)),
        normal: rect(150., 50., 920., 730.),
        maximized: false,
    }
}

#[test]
fn bounds_round_trip_with_screen_relative_offsets_and_display_changes() {
    let original = rect(-1600., 22., 1600., 900.);
    let bounds = rect(-1450., 72., 920., 730.);
    let display = saved().display;
    let stored = Placement::capture(None, display, original, WindowBounds::Windowed(bounds));
    assert_eq!(stored, Some(saved()));
    let profile = Preferences {
        main_window: stored,
        ..Default::default()
    };
    let restored: Preferences =
        serde_json::from_value(serde_json::to_value(profile).unwrap()).unwrap();
    let moved = rect(2000., 40., 1600., 900.);
    assert_eq!(
        restore(restored.main_window, display, moved).get_bounds(),
        rect(2150., 90., 920., 730.)
    );
    assert_eq!(
        restore(stored, Some(Uuid::from_u128(8)), moved).get_bounds(),
        rect(2340., 125., 920., 730.)
    );
}

#[test]
fn centered_windows_keep_whole_point_bounds_on_odd_visible_frames() {
    let visible = rect(-1601., 23., 1601., 957.);
    assert_eq!(
        restore(None, None, visible).get_bounds(),
        rect(-1441., 91., 1280., 820.)
    );
    assert_eq!(
        restore(Some(saved()), None, visible).get_bounds(),
        rect(-1261., 136., 920., 730.)
    );
}

#[test]
fn small_displays_keep_the_title_bar_reachable_after_a_resolution_change() {
    let small = rect(4., 32., 1024., 700.);
    assert_eq!(
        restore(Some(saved()), saved().display, small).get_bounds(),
        rect(108., 32., 920., 700.)
    );
    assert_eq!(restore(None, None, small).get_bounds(), small);
    let tiny = rect(0., 0., 450., 400.);
    assert_eq!(
        restore(None, None, tiny).get_bounds(),
        rect(0., 0., 480., 600.)
    );
}

#[test]
fn invalid_or_legacy_placement_keeps_other_preferences_and_uses_defaults() {
    let area = rect(0., 0., 1440., 900.);
    let default = rect(80., 40., 1280., 820.);
    for value in [
        r#"{"welcomed":true}"#,
        r#"{"welcomed":true,"main_window":{"display":42}}"#,
    ] {
        let profile: Preferences = serde_json::from_str(value).unwrap();
        assert!(profile.welcomed);
        assert_eq!(
            restore(profile.main_window, None, area).get_bounds(),
            default
        );
    }
    for normal in [rect(0., 0., 0., 0.), rect(100., 100., f32::INFINITY, 700.)] {
        let bad = Placement { normal, ..saved() };
        assert_eq!(restore(Some(bad), bad.display, area).get_bounds(), default);
    }
}

#[test]
fn maximizing_preserves_the_normal_frame_and_fullscreen_is_temporary() {
    let area = rect(0., 0., 1600., 900.);
    let old = saved();
    let next =
        Placement::capture(Some(old), old.display, area, WindowBounds::Maximized(area)).unwrap();
    assert!(
        matches!(restore(Some(next),old.display,area),WindowBounds::Maximized(r) if r==old.normal)
    );
    assert_eq!(
        Placement::capture(
            Some(next),
            old.display,
            area,
            WindowBounds::Fullscreen(area)
        ),
        None
    );
    assert_eq!(
        Placement::capture(
            Some(next),
            old.display,
            area,
            WindowBounds::Windowed(old.normal)
        ),
        Some(old)
    );
}

#[test]
fn x11_screens_without_a_unique_id_still_restore_their_local_offsets() {
    let area = rect(0., 0., 1600., 900.);
    let frame = rect(200., 85., 900., 630.);
    let stored = Placement::capture(None, None, area, WindowBounds::Windowed(frame));
    assert_eq!(restore(stored, None, area).get_bounds(), frame);
}

#[test]
fn minimized_or_invisible_frames_never_replace_live_positions() {
    let area = rect(0., 0., 1600., 900.);
    for bounds in [
        rect(-32000., -32000., 1000., 700.),
        rect(100., 130., 0., 200.),
    ] {
        assert!(
            Placement::capture(Some(saved()), None, area, WindowBounds::Windowed(bounds)).is_none()
        );
    }
}
