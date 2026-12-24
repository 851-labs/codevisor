use super::{
    Face,
    layout::{Definition, Images, Insets, Rect},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use gpui::{Size, point, size};
use hayro::{RenderCache, RenderSettings, hayro_syntax::Pdf};
use image::{RgbaImage, imageops};
use std::collections::HashMap;

const SCALE: f32 = 2.;
const MAX_DIMENSION: u32 = 4096;
const MAX_PIXELS: u32 = 8_000_000;
const MAX_PDF_BYTES: usize = 8 * 1024 * 1024;

pub(super) struct Artwork {
    pub dimensions: Size<f32>,
    pub pixels: RgbaImage,
}

impl Artwork {
    pub fn decode(data: &str, target: Option<Size<f32>>, budget: &mut u32) -> Option<Self> {
        if data.len() > MAX_PDF_BYTES || *budget == 0 {
            return None;
        }
        let bytes = STANDARD.decode(data).ok()?;
        let pdf = Pdf::new(bytes).ok()?;
        let page = pdf.pages().first()?;
        let (w, h) = page.render_dimensions();
        if !w.is_finite() || w <= 0. || !h.is_finite() || h <= 0. {
            return None;
        }
        let dimensions = target.unwrap_or_else(|| size(w, h));
        let (width, height) = raster_size(dimensions)?;
        *budget = budget.checked_sub(width * height)?;
        let settings = RenderSettings {
            width: Some(width as u16),
            height: Some(height as u16),
            x_scale: width as f32 / w,
            y_scale: height as f32 / h,
            ..Default::default()
        };
        let pixmap = hayro::render(page, &RenderCache::new(), &Default::default(), &settings);
        let mut bytes = pixmap.data_as_u8_slice().to_vec();
        for pixel in bytes.as_chunks_mut::<4>().0 {
            gpui::swap_rgba_pa_to_bgra(pixel);
        }
        let pixels = RgbaImage::from_raw(width, height, bytes)?;
        Some(Self { dimensions, pixels })
    }

    pub fn margins(&self) -> Insets {
        let frame = Rect::new(point(0., 0.), self.dimensions);
        let bounds = opaque_bounds(&self.pixels, frame).unwrap_or(frame);
        Insets {
            left: bounds.left(),
            right: frame.right() - bounds.right(),
            top: bounds.top(),
            bottom: frame.bottom() - bounds.bottom(),
        }
    }

    pub fn cutout(mut self, face: &Face) -> Option<RgbaImage> {
        let offset = (face.screen.origin - face.bezel.origin).map(|v| (v * SCALE).round() as usize);
        let frame = face.frame.as_ref().and_then(|frame| {
            let width = frame.size(0).width.0 as usize;
            Some((frame.as_bytes(0)?.as_chunks::<4>().0, width))
        });
        let mut visible = false;
        let mut masked = false;
        for (x, y, pixel) in self.pixels.enumerate_pixels_mut() {
            let alpha = pixel[3];
            visible |= alpha != 0;
            if alpha == 255 {
                pixel.0 = [0; 4];
                continue;
            }
            masked = true;
            pixel.0 = [0, 0, 0, 255 - alpha];
            let column = offset.x + x as usize;
            let row = offset.y + y as usize;
            if let Some((data, width)) = frame
                && column < width
                && let Some(color) = data.get(row * width + column)
            {
                for channel in 0..3 {
                    pixel[channel] = (u16::from(color[channel]) * u16::from(color[3]) / 255) as u8;
                }
            }
        }
        (visible && masked).then_some(self.pixels)
    }
}

pub(super) fn opaque_bounds(image: &RgbaImage, frame: Rect) -> Option<Rect> {
    let (width, height) = image.dimensions();
    if width < 3 || height < 3 {
        return None;
    }
    let row = |&x: &u32| image.get_pixel(x, height / 2)[3] > 127;
    let column = |&y: &u32| image.get_pixel(width / 2, y)[3] > 127;
    let x = |v: u32| frame.left() + frame.size.width * (v as f32 / width as f32);
    let y = |v: u32| frame.top() + frame.size.height * (v as f32 / height as f32);
    Some(Rect::from_corners(
        point(x((0..width).find(row)?), y((0..height).find(column)?)),
        point(
            x((0..width).rfind(row)? + 1),
            y((0..height).rfind(column)? + 1),
        ),
    ))
}

pub(super) struct Assets(HashMap<String, Artwork>);

impl Assets {
    pub fn decode(definition: &Definition, mut files: HashMap<String, String>) -> Self {
        let mut budget = 2 * MAX_PIXELS;
        Self(
            definition
                .image_names()
                .filter_map(|id| {
                    let (id, data) = files.remove_entry(id)?;
                    let image = Artwork::decode(&data, None, &mut budget)?;
                    Some((id, image))
                })
                .collect(),
        )
    }

    pub fn image(&self, name: &Option<String>) -> Option<&Artwork> {
        self.0.get(name.as_ref()?)
    }

    pub fn dimensions(&self, name: &str) -> Option<Size<f32>> {
        Some(self.0.get(name)?.dimensions)
    }

    pub fn bezel(&self, definition: &Definition, dimensions: Size<f32>) -> Option<RgbaImage> {
        let (width, height) = raster_size(dimensions)?;
        let mut bezel = RgbaImage::new(width, height);
        let composite = self.image(&definition.images.composite);
        if let (Some(image), Some(caps)) = (composite, definition.caps()) {
            draw_composite(&mut bezel, &image.pixels, caps);
        } else {
            self.draw_edges(&mut bezel, &definition.images, dimensions);
            if let Some(image) = composite
                && !bezel.pixels().any(|p| p[3] != 0)
            {
                return Some(stretch(&image.pixels, width, height));
            }
        }
        bezel.pixels().any(|p| p[3] != 0).then_some(bezel)
    }

    fn draw_edges(&self, bezel: &mut RgbaImage, images: &Images, dimensions: Size<f32>) {
        let width = dimensions.width;
        let height = dimensions.height;
        let extent = |id| {
            self.image(id)
                .map(|image| image.dimensions)
                .unwrap_or_default()
        };
        let tl = extent(&images.top_left);
        let tr = extent(&images.top_right);
        let bl = extent(&images.bottom_left);
        let br = extent(&images.bottom_right);
        let top = extent(&images.top);
        let bottom = extent(&images.bottom);
        let left = extent(&images.left);
        let right = extent(&images.right);
        let mut draw = |id, x, y, w, h| {
            if let Some(image) = self.image(id) {
                place(bezel, &image.pixels, Rect::new(point(x, y), size(w, h)));
            }
        };
        draw(&images.top_left, 0., 0., tl.width, tl.height);
        draw(&images.top_right, width - tr.width, 0., tr.width, tr.height);
        draw(
            &images.bottom_left,
            0.,
            height - bl.height,
            bl.width,
            bl.height,
        );
        draw(
            &images.bottom_right,
            width - br.width,
            height - br.height,
            br.width,
            br.height,
        );
        draw(
            &images.top,
            tl.width,
            0.,
            width - tl.width - tr.width,
            top.height,
        );
        draw(
            &images.bottom,
            bl.width,
            height - bottom.height,
            width - bl.width - br.width,
            bottom.height,
        );
        draw(
            &images.left,
            0.,
            tl.height,
            left.width,
            height - tl.height - bl.height,
        );
        draw(
            &images.right,
            width - right.width,
            tr.height,
            right.width,
            height - tr.height - br.height,
        );
    }
}

fn raster_size(dimensions: Size<f32>) -> Option<(u32, u32)> {
    let width = (dimensions.width * SCALE).ceil() as u32;
    let height = (dimensions.height * SCALE).ceil() as u32;
    let valid = 1..=MAX_DIMENSION;
    (valid.contains(&width) && valid.contains(&height) && width * height <= MAX_PIXELS)
        .then_some((width, height))
}

fn place(dest: &mut RgbaImage, source: &RgbaImage, rect: Rect) {
    let area = rect.map(|n| (n * SCALE).round() as i64);
    let width = area.size.width;
    let height = area.size.height;
    if width <= 0 || height <= 0 || width * height > i64::from(MAX_PIXELS) {
        return;
    }
    let dimensions = (width as u32, height as u32);
    if source.dimensions() == dimensions {
        imageops::overlay(dest, source, area.origin.x, area.origin.y);
    } else {
        let scaled = stretch(source, dimensions.0, dimensions.1);
        imageops::overlay(dest, &scaled, area.origin.x, area.origin.y);
    }
}

fn stretch(source: &RgbaImage, width: u32, height: u32) -> RgbaImage {
    imageops::resize(source, width, height, imageops::FilterType::Triangle)
}

fn draw_composite(target: &mut RgbaImage, source: &RgbaImage, caps: Insets) {
    let columns = spans(source.width(), target.width(), caps.left, caps.right);
    let rows = spans(source.height(), target.height(), caps.top, caps.bottom);
    for (sx, sw, dx, dw) in columns {
        for (sy, sh, dy, dh) in rows {
            if sw == 0 || sh == 0 || dw == 0 || dh == 0 {
                continue;
            }
            let piece = imageops::crop_imm(source, sx, sy, sw, sh).to_image();
            let piece = if (sw, sh) == (dw, dh) {
                piece
            } else {
                stretch(&piece, dw, dh)
            };
            imageops::replace(target, &piece, dx.into(), dy.into());
        }
    }
}

fn spans(source: u32, target: u32, start: f32, end: f32) -> [(u32, u32, u32, u32); 3] {
    let cap = |n: f32| ((n * SCALE).round() as u32).min(source.min(target) / 2);
    let first = cap(start);
    let last = cap(end);
    let middle = source - first - last;
    [
        (0, first, 0, first),
        (
            first + middle / 4,
            middle.min(SCALE as u32),
            first,
            target - first - last,
        ),
        (source - last, last, target - last, last),
    ]
}
