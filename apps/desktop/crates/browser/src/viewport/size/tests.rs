use super::Dimensions as Size;

#[test]
fn input_is_bounded_in_css_pixels() {
    assert_eq!(Size::read("390", " 844 "), Some(Size::PHONE));
    assert_eq!(
        Size::read("1", "10000").unwrap().rotated(),
        Size::read("10000", "1").unwrap()
    );
    for input in [
        "", "0", "-1", "8.8", "1e2", "+40", "10,000", "10001", "65536", "١",
    ] {
        assert_eq!(Size::read("768", input), None);
        assert_eq!(Size::read(input, "768"), None);
    }
}

#[test]
fn phone_never_enlarges_or_crops_and_can_be_shown_sideways() {
    let phone = Size::PHONE;
    let portrait = phone.fit(1100., 850., 1.).unwrap();
    assert_eq!(
        (portrait.width, portrait.height, portrait.zoom),
        (390, 844, 1.)
    );
    let landscape = phone.rotated().fit(1000., 500., 1.).unwrap();
    assert_eq!(
        (landscape.width, landscape.height, landscape.zoom),
        (844, 390, 1.)
    );
    assert_eq!(phone.rotated().rotated(), phone);
}

#[test]
fn unusable_panes_cannot_send_invalid_zoom_to_the_native_engine() {
    let size = Size::DESKTOP;
    for w in [0., -1., f32::NAN, f32::INFINITY, 143.99] {
        assert!(size.fit(w, 900., 1.).is_none());
    }
    assert!(size.fit(1000., 0., 1.).is_none());
    let minimum = size.fit(144., 90., 1.).unwrap();
    assert_eq!(
        (minimum.width, minimum.height, minimum.zoom),
        (144, 90, 0.1)
    );
}

#[test]
fn common_breakpoints_can_be_reported_at_native_pixel_precision() {
    for preset in [Size::PHONE, Size::TABLET, Size::RESPONSIVE, Size::DESKTOP] {
        for size in [preset, preset.rotated()] {
            for (w, h) in [(780., 604.), (1073., 669.), (511., 751.), (386.5, 638.)] {
                let f = size.fit(w, h, 1.).unwrap();
                assert!(f32::from(f.width) <= w && f32::from(f.height) <= h);
                assert!((0.1..=1.).contains(&f.zoom));
                let css = |edge: u16| (f64::from(edge) / f.zoom).floor() as u16;
                assert_eq!(
                    (css(f.width), css(f.height)),
                    (size.width, size.height),
                    "{size:?} {w} {h} {f:?}"
                );
            }
        }
    }
}

#[test]
fn native_fractional_page_zoom_does_not_round_down_to_the_previous_breakpoint() {
    for (target, w, h) in [
        (Size::PHONE, 375., 703.),
        (Size::PHONE.rotated(), 375., 681.),
        (Size::DESKTOP, 375., 681.),
        (Size::TABLET, 375., 681.),
        (Size::RESPONSIVE, 375., 681.),
    ] {
        let f = target.fit(w, h, 1.).unwrap();
        let css = |edge: u16| (f64::from(edge) / f64::from(f.zoom as f32)).floor() as u16;
        assert_eq!(
            (css(f.width), css(f.height)),
            (target.width, target.height),
            "{target:?} {f:?}"
        );
    }
}

#[test]
fn fractional_host_scaling_is_independent_of_the_browsers_own_density() {
    for (host, gtk) in [(1.25, 1.), (1.5, 1.), (2., 1.), (2., 2.), (1.5, 2.)] {
        for (scale, density) in [(host / gtk, 1.), (host, host)] {
            for size in [Size::PHONE, Size::TABLET, Size::RESPONSIVE, Size::DESKTOP] {
                let (w, h) = (375. * scale, 653. * scale);
                let f = size.fit(w, h, density).unwrap();
                let css =
                    |edge: u16| (f64::from(edge) / (f.zoom * f64::from(density))).floor() as u16;
                assert_eq!(
                    (css(f.width), css(f.height)),
                    (size.width, size.height),
                    "{host}/{gtk} {density} {f:?}"
                );
                assert!(f32::from(f.width) <= w && f32::from(f.height) <= h);
            }
        }
    }
}

#[test]
fn subpixel_targets_cannot_claim_a_false_breakpoint() {
    assert!(
        Size::read("1", "5000")
            .unwrap()
            .fit(450., 610., 1.)
            .is_none()
    );
    for scale in [0., -1., f32::NAN, f32::INFINITY] {
        assert!(Size::PHONE.fit(640., 900., scale).is_none());
    }
}
