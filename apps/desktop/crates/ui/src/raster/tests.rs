use super::{GifDecoder, Limits, animation};
use image::{Frame, RgbaImage, codecs::gif::GifEncoder};
use std::io::Cursor;

#[test]
fn a_tiny_animation_cannot_exceed_its_frame_budget() {
    let mut data = Vec::new();
    {
        let mut writer = GifEncoder::new(&mut data);
        for _ in 0..3 {
            writer
                .encode_frame(Frame::new(RgbaImage::new(1, 1)))
                .unwrap();
        }
    }
    let frames = || GifDecoder::new(Cursor::new(&data)).unwrap();
    assert_eq!(
        animation(frames(), Limits::default(), 3)
            .unwrap()
            .frame_count(),
        3
    );
    assert!(animation(frames(), Limits::default(), 2).is_err());
}

#[test]
fn bounded_artwork_respects_format_dimensions_and_output_size() {
    use image::{
        ExtendedColorType, ImageEncoder,
        codecs::{png::PngEncoder, webp::WebPEncoder},
    };
    let pixels = [32; 4 * 3 * 3];
    let mut png = Vec::new();
    PngEncoder::new(&mut png)
        .write_image(&pixels, 3, 3, ExtendedColorType::Rgba8)
        .unwrap();
    let mut webp = Vec::new();
    WebPEncoder::new_lossless(&mut webp)
        .write_image(&pixels, 3, 3, ExtendedColorType::Rgba8)
        .unwrap();

    let budget = super::Budget {
        edge: 3,
        bytes: 8 * 1024 * 1024,
        frames: 1,
    };
    assert_eq!(budget.png(&png, 2).unwrap().size(0).width.0, 2);
    assert_eq!(budget.webp(&webp).unwrap().size(0).width.0, 3);
    assert!(budget.webp(&png).is_err());
    assert!(budget.png(&webp, 2).is_err());
    let small = super::Budget { edge: 2, ..budget };
    assert!(small.webp(&webp).is_err());
    assert!(small.png(&png, 2).is_err());
    let limited = super::Budget {
        bytes: 35,
        ..budget
    };
    assert!(limited.webp(&webp).is_err());
}
