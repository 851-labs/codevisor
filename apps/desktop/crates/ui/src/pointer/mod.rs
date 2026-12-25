use gpui::{AnyWindowHandle, App, ImageId, Point, RenderImage, Window};
use image::{RgbaImage, imageops};

#[cfg(test)]
mod tests;

#[cfg(target_os = "linux")]
#[path = "linux.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "macos.rs"]
mod platform;
#[cfg(target_os = "windows")]
#[path = "windows.rs"]
mod platform;

#[derive(Clone, Copy, Debug, PartialEq)]
struct Spec {
    width: u32,
    height: u32,
    hotspot: [u32; 2],
    density: f32,
}

impl Spec {
    fn new(
        (width, height): (u32, u32),
        hotspot: Point<f32>,
        scale: f32,
        density: f32,
    ) -> Option<Self> {
        if !(1..=256).contains(&width)
            || !(1..=256).contains(&height)
            || !(0.0..width as f32).contains(&hotspot.x)
            || !(0.0..height as f32).contains(&hotspot.y)
            || !scale.is_finite()
            || scale <= 0.
            || !density.is_finite()
            || density <= 0.
        {
            return None;
        }
        let max = (128. * density).min(256.);
        let factor = (scale * density).min(max / width.max(height) as f32);
        let dimension = |n: u32| ((n as f32 * factor).round() as u32).max(1);
        let width = dimension(width);
        let height = dimension(height);
        Some(Self {
            width,
            height,
            hotspot: [
                ((hotspot.x * factor).round() as u32).min(width - 1),
                ((hotspot.y * factor).round() as u32).min(height - 1),
            ],
            density,
        })
    }

    fn rgba(self, image: &RenderImage) -> Option<RgbaImage> {
        let source = image.size(0);
        let (w, h) = (source.width.0 as u32, source.height.0 as u32);
        let mut rgba = RgbaImage::from_raw(w, h, image.as_bytes(0)?.to_vec())?;
        for pixel in rgba.pixels_mut() {
            pixel.0.swap(0, 2);
        }
        if (w, h) != (self.width, self.height) {
            rgba = imageops::resize(
                &rgba,
                self.width,
                self.height,
                imageops::FilterType::Triangle,
            );
        }
        rgba.pixels().any(|p| p[3] != 0).then_some(rgba)
    }
}

#[derive(Default)]
pub struct PointerCursor {
    key: Option<(AnyWindowHandle, ImageId, Spec)>,
    installed: Option<platform::Cursor>,
}

impl PointerCursor {
    pub fn clear(&mut self) {
        self.installed = None;
        self.key = None;
    }

    pub fn show(
        &mut self,
        image: &RenderImage,
        hotspot: Point<f32>,
        scale: f32,
        window: &Window,
        cx: &mut App,
    ) {
        if !window.is_window_active() || !window.is_window_hovered() {
            return self.clear();
        }
        let size = image.size(0);
        let dimensions = (size.width.0 as u32, size.height.0 as u32);
        let Some(spec) = Spec::new(dimensions, hotspot, scale, window.scale_factor()) else {
            return self.clear();
        };
        let key = (window.window_handle(), image.id, spec);
        if self.key != Some(key) {
            self.clear();
            self.key = Some(key);
            self.installed = spec
                .rgba(image)
                .and_then(|pixels| platform::Cursor::new(pixels, spec, window, cx));
        }
        if let Some(cursor) = &self.installed {
            cursor.show();
        }
    }
}
