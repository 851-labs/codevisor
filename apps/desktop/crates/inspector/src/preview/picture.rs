use anyhow::{Context as _, Result, ensure};
use gpui::RenderImage;
use image::{
    AnimationDecoder, DynamicImage, Frame, ImageDecoder, ImageFormat, ImageReader, Limits,
    RgbaImage,
    codecs::{gif::GifDecoder, png::PngDecoder, webp::WebPDecoder},
};
use resvg::{
    tiny_skia::{Pixmap, Transform},
    usvg,
};
use std::{
    io::Cursor,
    sync::{Arc, LazyLock},
};

const MAX_TEXTURE_EDGE: u32 = 8192;
const MAX_DECODED_BYTES: u64 = 192 * 1024 * 1024;
pub(super) const VECTOR_EDGE: u32 = 2048;

pub(super) fn raster(bytes: &[u8]) -> Result<Arc<RenderImage>> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_TEXTURE_EDGE);
    limits.max_image_height = Some(MAX_TEXTURE_EDGE);
    limits.max_alloc = Some(MAX_DECODED_BYTES);
    reader.limits(limits.clone());
    match reader.format() {
        Some(ImageFormat::Png) => {
            let decoder = PngDecoder::with_limits(reader.into_inner(), limits.clone())?;
            if decoder.is_apng()? {
                animation(decoder.apng()?, limits)
            } else {
                still(decoder, limits, MAX_TEXTURE_EDGE)
            }
        }
        Some(ImageFormat::Gif) => {
            let mut decoder = GifDecoder::new(reader.into_inner())?;
            decoder.set_limits(limits.clone())?;
            animation(decoder, limits)
        }
        Some(ImageFormat::WebP) => {
            let mut decoder = WebPDecoder::new(reader.into_inner())?;
            if decoder.has_animation() {
                decoder.set_limits(limits.clone())?;
                animation(decoder, limits)
            } else {
                still(decoder, limits, MAX_TEXTURE_EDGE)
            }
        }
        _ => still(reader.into_decoder()?, limits, MAX_TEXTURE_EDGE),
    }
}

pub(super) fn thumbnail(bytes: &[u8], edge: u32) -> Result<Arc<RenderImage>> {
    let mut reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(2048);
    limits.max_image_height = Some(2048);
    limits.max_alloc = Some(16 * 1024 * 1024);
    reader.limits(limits.clone());
    still(reader.into_decoder()?, limits, edge)
}

fn still(mut decoder: impl ImageDecoder, limits: Limits, edge: u32) -> Result<Arc<RenderImage>> {
    let budget = limits.max_alloc.unwrap_or(MAX_DECODED_BYTES);
    decoder.set_limits(limits)?;
    let (width, height) = decoder.dimensions();
    ensure!(
        decoder.total_bytes() <= budget && u64::from(width) * u64::from(height) <= budget / 4,
        "Image too large"
    );
    let orientation = decoder.orientation()?;
    let mut image = DynamicImage::from_decoder(decoder)?;
    image.apply_orientation(orientation);
    if width.max(height) > edge {
        image = image.thumbnail(edge, edge);
    }
    Ok(single_frame(image.into_rgba8()))
}

fn single_frame(image: RgbaImage) -> Arc<RenderImage> {
    let mut frame = Frame::new(image);
    to_bgra(&mut frame);
    Arc::new(RenderImage::new([frame]))
}

fn animation<'a>(
    decoder: impl AnimationDecoder<'a>,
    mut limits: Limits,
) -> Result<Arc<RenderImage>> {
    let mut frames = Vec::new();
    for frame in decoder.into_frames() {
        let mut frame = frame?;
        limits.reserve((frame.buffer().len() + size_of::<Frame>()) as u64)?;
        to_bgra(&mut frame);
        frames.push(frame);
    }
    ensure!(!frames.is_empty(), "Image contains no frames");
    Ok(Arc::new(RenderImage::new(frames)))
}

fn to_bgra(frame: &mut Frame) {
    for pixel in frame.buffer_mut().as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
    }
}

pub(super) fn vector(data: &[u8], edge: u32) -> Result<Arc<RenderImage>> {
    let mut options = usvg::Options::default();
    if data.windows(5).any(|prefix| prefix == b"<text") {
        options.fontdb = FONTS.clone();
    }
    // A remote SVG may embed data, but must never resolve paths on this device.
    options.image_href_resolver.resolve_string = Box::new(|_, _| None);
    let tree = usvg::Tree::from_str(std::str::from_utf8(data)?, &options)?;
    let size = tree.size();
    let scale = edge as f32 / size.width().max(size.height());
    let width = (size.width() * scale).round().max(1.) as u32;
    let height = (size.height() * scale).round().max(1.) as u32;
    let mut map = Pixmap::new(width, height).context("Invalid SVG dimensions")?;
    resvg::render(
        &tree,
        Transform::from_scale(scale, scale),
        &mut map.as_mut(),
    );
    let image =
        RgbaImage::from_raw(width, height, map.take_demultiplied()).context("Invalid SVG image")?;
    Ok(single_frame(image))
}

static FONTS: LazyLock<Arc<usvg::fontdb::Database>> = LazyLock::new(|| {
    let mut db = usvg::fontdb::Database::new();
    db.load_system_fonts();
    Arc::new(db)
});

#[cfg(test)]
mod tests {
    use super::{raster, thumbnail, vector};
    use image::{Delay, Frame, Rgba, RgbaImage, codecs::gif::GifEncoder};

    #[test]
    fn originals_keep_animation_timing_while_thumbnails_decode_only_the_first_frame() {
        let mut data = Vec::new();
        {
            let mut encoder = GifEncoder::new(&mut data);
            for (color, ms) in [([255, 0, 0, 255], 40), ([0, 0, 255, 255], 120)] {
                encoder
                    .encode_frame(Frame::from_parts(
                        RgbaImage::from_pixel(2, 1, Rgba(color)),
                        0,
                        0,
                        Delay::from_numer_denom_ms(ms, 1),
                    ))
                    .unwrap();
            }
        }
        let original = raster(&data).unwrap();
        assert_eq!(original.frame_count(), 2);
        assert_eq!(original.delay(0), Delay::from_numer_denom_ms(40, 1));
        assert_eq!(original.delay(1), Delay::from_numer_denom_ms(120, 1));
        assert_eq!(&original.as_bytes(1).unwrap()[..4], &[255, 0, 0, 255]);
        let preview = thumbnail(&data, 320).unwrap();
        assert_eq!(preview.frame_count(), 1);
        assert_eq!(preview.as_bytes(0), original.as_bytes(0));
    }

    #[test]
    fn thumbnails_reject_oversized_frames_before_decoding_pixels() {
        let mut data = b"P6\n2049 1\n255\n".to_vec();
        data.extend_from_slice(&[0; 2049 * 3]);
        assert!(thumbnail(&data, 320).is_err());
        assert_eq!(raster(&data).unwrap().size(0).width.0, 2049);
    }

    #[test]
    fn gallery_tiles_keep_the_aspect_ratio_without_caching_a_full_poster() {
        let mut data = b"P6\n640 320\n255\n".to_vec();
        data.resize(data.len() + 640 * 320 * 3, 0);
        let tile = thumbnail(&data, 320).unwrap();
        let poster = thumbnail(&data, 2048).unwrap();
        assert_eq!(tile.size(0).width.0, 320);
        assert_eq!(tile.size(0).height.0, 160);
        assert_eq!(tile.as_bytes(0).unwrap().len(), 320 * 160 * 4);
        assert_eq!(poster.size(0).width.0, 640);
    }

    #[test]
    fn vectors_fit_the_long_edge_and_preserve_color_and_transparency() {
        let svg = br##"<svg xmlns="http://www.w3.org/2000/svg" width="200000" height="100000" viewBox="0 0 2 1">
          <path fill="#ff0000" opacity=".5" d="M0 0h1v1H0z"/>
        </svg>"##;
        let frame = vector(svg, 8).unwrap();
        assert_eq!(frame.size(0).width.0, 8);
        assert_eq!(frame.size(0).height.0, 4);
        let pixels = frame.as_bytes(0).unwrap();
        assert_eq!(&pixels[..4], &[0, 0, 255, 128]);
        assert_eq!(&pixels[28..32], &[0; 4]);
        assert!(vector(b"not xml", 8).is_err());
    }

    #[test]
    fn external_svg_references_do_not_read_a_client_file() {
        let temp = tempfile::tempdir().unwrap();
        let target = temp.path().join("private.svg");
        std::fs::write(&target, br#"<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>"#).unwrap();
        let svg = format!(
            r#"<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><image href="{}" width="1" height="1"/></svg>"#,
            target.display()
        );
        let image = vector(svg.as_bytes(), 1).unwrap();
        assert_eq!(image.as_bytes(0).unwrap(), &[0; 4]);
    }

    #[test]
    fn raster_preview_recognizes_bytes_and_converts_to_the_gpui_channel_order() {
        let frame = raster(b"P6\n1 1\n255\n\x01\x02\x03").unwrap();
        assert_eq!(frame.as_bytes(0).unwrap(), &[3, 2, 1, 255]);
        assert!(raster(b"%PDF-1.4").is_err());
    }
}
