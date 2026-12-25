use super::drawing::Mark;
use anyhow::{Context as _, Result};
use desktop_core::download_name;
use desktop_media::transfer;
use gpui::{Image, ImageFormat, RenderImage};
use std::path::Path;
use tiny_skia::{ColorU8, FillRule, LineCap, LineJoin, Paint, Pixmap, Stroke, Transform};

pub(super) fn name(original: &str, context: Option<&str>) -> String {
    let suffix = match context {
        Some(label) => format!(" {label} annotated.png"),
        None => " annotated.png".to_owned(),
    };
    let leaf = transfer::suggested_name(original);
    let stem = Path::new(&leaf)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .filter(|stem| stem.len() + suffix.len() <= download_name::MAX_SUGGESTION_BYTES)
        .unwrap_or(download_name::FALLBACK);
    format!("{stem}{suffix}")
}

fn dimensions(width: u32, height: u32) -> (u32, u32) {
    let scale = (16_000_000. / (width as f64 * height as f64))
        .sqrt()
        .min(1.);
    let edge = |value| (value as f64 * scale).max(1.) as u32;
    (edge(width), edge(height))
}

pub(super) fn png(image: &RenderImage, marks: &[Mark]) -> Result<Image> {
    let source = image.as_bytes(0).context("No image to annotate")?;
    let (pixels, _) = source.as_chunks::<4>();
    let size = image.size(0);
    let (w, h) = (size.width.0 as u32, size.height.0 as u32);
    let (width, height) = dimensions(w, h);
    let mut canvas = Pixmap::new(width, height).context("Invalid image size")?;
    for (y, row) in canvas
        .pixels_mut()
        .chunks_exact_mut(width as usize)
        .enumerate()
    {
        let line = (y * h as usize / height as usize) * w as usize;
        for (x, pixel) in row.iter_mut().enumerate() {
            let [b, g, r, a] = pixels[line + x * w as usize / width as usize];
            *pixel = ColorU8::from_rgba(r, g, b, a).premultiply();
        }
    }
    let transform = Transform::from_scale(width as f32 / w as f32, height as f32 / h as f32);
    paint(canvas, marks, transform)
}

pub(super) fn layer(width: u32, height: u32, marks: &[Mark]) -> Result<Image> {
    anyhow::ensure!(
        (1..=2048).contains(&width) && (1..=2048).contains(&height),
        "Invalid model dimensions"
    );
    let canvas = Pixmap::new(width, height).context("Invalid image size")?;
    paint(canvas, marks, Transform::identity())
}

fn paint(mut canvas: Pixmap, marks: &[Mark], transform: Transform) -> Result<Image> {
    for mark in marks {
        let [_, red, green, blue] = mark.color.to_be_bytes();
        let mut paint = Paint::default();
        paint.set_color_rgba8(red, green, blue, 255);
        if mark.filled {
            canvas.fill_path(&mark.path, &paint, FillRule::Winding, transform, None);
        } else {
            let stroke = Stroke {
                width: mark.width,
                line_cap: LineCap::Round,
                line_join: LineJoin::Round,
                ..Stroke::default()
            };
            canvas.stroke_path(&mark.path, &paint, &stroke, transform, None);
        }
    }
    Ok(Image::from_bytes(ImageFormat::Png, canvas.encode_png()?))
}

#[cfg(test)]
mod tests {
    use super::super::drawing::Drawing;
    use super::*;
    use tiny_skia::Point;

    #[test]
    fn markup_keeps_the_png_suffix_even_when_the_source_name_is_unsafe_or_too_long() {
        assert_eq!(
            name(r"..\images/plot.v2.jpg", None),
            "plot.v2 annotated.png"
        );
        assert_eq!(name("AUX.png", None), "download-AUX annotated.png");
        assert_eq!(name("file\u{202e}.jpg", None), "download annotated.png");
        let long = format!("{}.jpg", "é".repeat(105));
        assert_eq!(name(&long, None), "download annotated.png");
        assert_eq!(
            name("folder/proposal.pdf", Some("page 2")),
            "proposal page 2 annotated.png"
        );
        assert_eq!(
            name("screen.mov", Some("at 01m05s")),
            "screen at 01m05s annotated.png"
        );
        assert_eq!(
            name(&format!("{}.pdf", "a".repeat(203)), Some("page 2")),
            "download page 2 annotated.png"
        );
    }

    #[test]
    fn moving_a_model_paints_only_the_ink_in_the_original_coordinates() {
        let mut drawing = Drawing::default();
        let point = Point::from_xy(8., 10.);
        drawing.begin(point, 1.);
        drawing.end(point);
        let bytes = layer(24, 32, &drawing.marks).unwrap().bytes;
        let mask = Pixmap::decode_png(&bytes).unwrap();
        assert_eq!((mask.width(), mask.height()), (24, 32));
        assert_eq!(mask.pixel(8, 10).unwrap().red(), 255);
        assert_eq!(mask.pixel(0, 0).unwrap().alpha(), 0);
        assert!(layer(2049, 1, &[]).is_err());
        assert!(layer(1, 0, &[]).is_err());
    }

    #[test]
    fn export_preserves_color_and_transparency_and_draws_in_original_image_coordinates() {
        let mut background = Pixmap::new(16, 10).unwrap();
        background.pixels_mut()[0] = ColorU8::from_rgba(0, 0, 255, 128).premultiply();
        let original = desktop_media::preview::raster(&background.encode_png().unwrap()).unwrap();
        let mut drawing = Drawing::default();
        let point = Point::from_xy(6., 5.);
        drawing.begin(point, 1.);
        drawing.end(point);
        let image = png(&original, &drawing.marks).unwrap();
        let result = Pixmap::decode_png(&image.bytes).unwrap();
        assert_eq!(result.pixel(0, 0), background.pixel(0, 0));
        assert_eq!(result.pixel(8, 6), background.pixel(8, 6));
        assert_eq!(result.pixel(6, 5).unwrap().red(), 255);
        assert_eq!(result.pixel(6, 5).unwrap().blue(), 54);
        assert_eq!(dimensions(8000, 8000), (4000, 4000));
    }
}
