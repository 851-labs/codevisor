use anyhow::{Context as _, Result};
use desktop_ui::raster::single_frame;
pub use desktop_ui::raster::{raster, thumbnail};
use gpui::RenderImage;
use image::RgbaImage;
use resvg::{
    tiny_skia::{Pixmap, Transform},
    usvg,
};
use std::sync::{Arc, LazyLock};

pub(super) const VECTOR_EDGE: u32 = 2048;

pub fn vector(data: &[u8], edge: u32) -> Result<Arc<RenderImage>> {
    let mut options = usvg::Options::default();
    if data.windows(5).any(|prefix| prefix == b"<text") {
        options.fontdb = FONTS.clone();
    }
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
        let svg = r##"<svg xmlns="http://www.w3.org/2000/svg" width="200000" height="100000" viewBox="0 0 2 1">
          <path fill="#ff0000" opacity=".5" d="M0 0h1v1H0z"/>
        </svg>"##.as_bytes();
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
        std::fs::write(&target, r#"<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"><rect width="1" height="1"/></svg>"#).unwrap();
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
