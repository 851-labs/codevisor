use super::*;
use gpui::point;
use image::{Frame, RgbaImage};

#[test]
fn scales_hotspots_in_device_pixels_and_clamps_the_last_pixel() {
    let s = Spec::new((24, 30), point(15., 3.), 0.5, 2.).unwrap();
    assert_eq!((s.width, s.height, s.hotspot), (24, 30, [15, 3]));
    let small = Spec::new((32, 24), point(31., 23.), 0.5, 1.).unwrap();
    assert_eq!(
        (small.width, small.height, small.hotspot),
        (16, 12, [15, 11])
    );
    let large = Spec::new((64, 128), point(32., 64.), 100., 2.).unwrap();
    assert_eq!(
        (large.width, large.height, large.hotspot),
        (128, 256, [64, 128])
    );
    assert_eq!(
        large,
        Spec::new((64, 128), point(32., 64.), 1., 2.).unwrap()
    );
    assert_ne!(s, Spec::new((24, 30), point(15., 3.), 1., 1.).unwrap());
}

#[test]
fn invalid_or_transparent_sources_never_install_a_pointer() {
    for dims in [(0, 1), (1, 0), (257, 4), (4, u32::MAX)] {
        assert!(Spec::new(dims, point(0., 0.), 1., 1.).is_none());
    }
    for scale in [f32::NAN, f32::INFINITY, 0., -1.] {
        assert!(Spec::new((4, 4), point(0., 0.), scale, 2.).is_none());
        assert!(Spec::new((4, 4), point(0., 0.), 1., scale).is_none());
    }
    for coord in [-1., 4., f32::NAN] {
        assert!(Spec::new((4, 4), point(0., coord), 1., 1.).is_none());
    }
    let transparent = RenderImage::new([Frame::new(RgbaImage::new(2, 2))]);
    let s = Spec::new((2, 2), point(0., 0.), 1., 1.).unwrap();
    assert!(s.rgba(&transparent).is_none());
}

#[test]
fn converts_the_gpui_bgra_pixels_once_and_keeps_alpha() {
    let input = RgbaImage::from_raw(2, 1, vec![16, 32, 208, 128, 61, 45, 2, 255]).unwrap();
    let image = RenderImage::new([Frame::new(input)]);
    let s = Spec::new((2, 1), point(1., 0.), 1., 1.).unwrap();
    assert_eq!(
        s.rgba(&image).unwrap().as_raw(),
        &[208, 32, 16, 128, 2, 45, 61, 255]
    );
    assert_eq!(image.as_bytes(0).unwrap()[0], 16);
}
