use super::{Layout, MAX_VISIBLE, MAX_ZOOM, MIN_ZOOM, point, px, size};

fn reading(sheets: &[[f32; 2]], factor: f32) -> Layout {
    Layout::new(sheets, size(px(624.), px(824.)), factor)
}

fn ids(layout: &Layout) -> Vec<usize> {
    layout.visible().map(|(i, _)| i).collect()
}

#[test]
fn a_postage_stamp_cover_and_a_poster_cannot_make_the_other_pages_unreadable() {
    for cover in [[1., 1.], [14400., 14400.]] {
        let layout = reading(&[cover, [600., 800.], [14400., 8000.]], 1.);
        for i in 1..=2 {
            layout.go(i);
            let bounds = layout.visible().find(|(j, _)| *j == i).unwrap().1;
            assert!(bounds.size.width <= px(600.) && bounds.size.height <= px(800.));
            assert!(bounds.size.width.max(bounds.size.height) >= px(300.));
        }
    }
}

#[test]
fn page_edges_and_mixed_sizes_follow_the_same_physical_scale() {
    let layout = Layout::new(
        &[[600., 800.], [800., 600.], [300., 400.]],
        size(px(824.), px(824.)),
        1.,
    );
    assert_eq!(ids(&layout), [0]);
    let first = layout.visible().next().unwrap().1;
    assert_eq!(first.origin, point(px(112.), px(12.)));
    assert_eq!(first.size, size(px(600.), px(800.)));
    layout.pan(point(px(0.), px(-1.)));
    assert_eq!(ids(&layout), [0, 1]);
    let second = layout.visible().last().unwrap().1;
    assert_eq!(second.size, size(px(800.), px(600.)));
    assert_eq!(second.origin, point(px(12.), px(823.)));
    assert_eq!(layout.current().index, 0);
    layout.go(1);
    assert_eq!(ids(&layout), [0, 1, 2]);
    assert_eq!(layout.current().index, 1);
    layout.go(2);
    assert_eq!(layout.current().index, 2);
    assert_eq!(
        layout.visible().last().unwrap().1.center(),
        point(px(412.), px(412.))
    );
    layout.go(5);
    assert_eq!(layout.current().index, 2);
}

#[test]
fn zoom_keeps_the_pointer_over_the_same_page_coordinate_and_resize_follows_the_center() {
    let sizes = [[600., 800.]; 3];
    let fit = reading(&sizes, 1.);
    fit.go(1);
    let pointer = point(px(180.), px(300.));
    let before = fit.visible().find(|(i, _)| *i == 1).unwrap().1;
    let zoom = reading(&sizes, 2.);
    zoom.anchor(&fit, Some(pointer));
    let after = zoom.visible().next().unwrap().1;
    assert_eq!(zoom.current().index, 1);
    assert_eq!(pointer - after.origin, (pointer - before.origin) * 2.);
    let resized = Layout::new(&sizes, size(px(420.), px(560.)), 2.);
    resized.anchor(&zoom, None);
    assert_eq!(resized.current().index, 1);
    let zoomed = (px(412.) - after.top()) / after.size.height;
    let page = resized.visible().next().unwrap().1;
    assert!(((px(280.) - page.top()) / page.size.height - zoomed).abs() < 0.0001);
}

#[test]
fn long_pdf_navigation_keeps_subpixel_motion_near_the_end_and_clamps_the_scrollbar() {
    let layout = reading(&[[600., 800.]; 10_000], 999.);
    assert_eq!(layout.factor, MAX_ZOOM);
    assert!(layout.extent().height.as_f32() > 60_000_000.);
    layout.go(9999);
    let last = layout.visible().last().unwrap().1;
    layout.pan(point(px(0.), px(-0.5)));
    assert_eq!(
        layout.visible().last().unwrap().1.top(),
        last.top() - px(0.5)
    );
    layout.set_offset(point(px(200.), px(-90_000_000.)));
    assert_eq!(layout.current().index, 9999);
    assert_eq!(layout.offset().x, px(0.));
    layout.set_offset(point(px(300.), px(600.)));
    assert_eq!(layout.offset(), point(px(0.), px(0.)));
    assert_eq!(layout.current().index, 0);
}

#[test]
fn visibility_is_bounded_even_for_very_short_pages_and_ignores_horizontal_misses() {
    let layout = reading(&[[1200., 1.]; 10_000], 0.);
    assert_eq!(layout.factor, MIN_ZOOM);
    for i in [0, 1, 500, 9800, 9999] {
        layout.go(i);
        let seen = ids(&layout);
        assert!(seen.len() <= MAX_VISIBLE);
        assert!(layout.targets().len() <= MAX_VISIBLE);
        assert!(seen.contains(&i));
        assert_eq!(layout.current().index, i);
    }
    let mixed = reading(&[[100., 800.], [2000., 20.]], 3.);
    mixed.pan(point(px(0.), px(-2000.)));
    assert_eq!(ids(&mixed), [0, 1]);
    mixed.pan(point(px(3000.), px(0.)));
    assert_eq!(ids(&mixed), [1]);
}

#[test]
fn worker_starts_with_the_active_page_and_never_schedules_a_skipped_range() {
    let layout = reading(&[[600., 800.]; 10_000], 1.);
    assert_eq!(layout.targets(), [0, 1]);
    layout.go(6000);
    assert_eq!(layout.targets(), [6000, 6001, 5999]);
    layout.pan(point(px(0.), px(-500.)));
    assert_eq!(layout.targets(), [6001, 6000, 6002]);
    layout.go(9999);
    assert_eq!(layout.targets(), [9999, 9998]);
}
