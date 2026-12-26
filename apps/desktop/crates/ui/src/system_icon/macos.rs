use super::SystemIcon;
use gpui::{App, Global, Hsla, RenderImage, Window};
use image::RgbaImage;
use std::{
    collections::HashMap,
    ffi::{CString, c_char},
    sync::Arc,
};

unsafe extern "C" {
    fn CVDrawSystemIcon(
        name: *const c_char,
        pixels: *mut u8,
        edge: u32,
        points: f64,
        scale: f64,
        weight: u16,
    ) -> bool;
}

#[derive(Hash, PartialEq, Eq, Clone, Copy)]
struct Key {
    name: &'static str,
    edge: u32,
    side: u8,
    points: u8,
    weight: u16,
    color: u32,
}

#[derive(Default)]
struct Symbols(HashMap<Key, Option<Arc<RenderImage>>>);

impl Global for Symbols {}

pub(super) fn render(
    icon: &SystemIcon,
    color: Hsla,
    window: &Window,
    cx: &mut App,
) -> Option<Arc<RenderImage>> {
    let key = Key {
        name: icon.name,
        edge: (f32::from(icon.side) * window.scale_factor()).round() as u32,
        side: icon.side,
        points: icon.points,
        weight: icon.weight.0 as u16,
        color: color.to_rgb().into(),
    };
    let cache = &mut cx.default_global::<Symbols>().0;
    if let Some(hit) = cache.get(&key) {
        return hit.clone();
    }
    if cache.len() >= 512 {
        let old = std::mem::take(cache);
        cx.defer(move |cx| {
            for image in old.into_values().flatten() {
                cx.drop_image(image, None);
            }
        });
    }
    let icon = key.draw();
    cx.default_global::<Symbols>().0.insert(key, icon.clone());
    icon
}

impl Key {
    fn draw(self) -> Option<Arc<RenderImage>> {
        if !(1..=192).contains(&self.edge) || self.side == 0 {
            return None;
        }
        let name = CString::new(self.name).ok()?;
        let mut bitmap = RgbaImage::new(self.edge, self.edge);
        let drawn = unsafe {
            CVDrawSystemIcon(
                name.as_ptr(),
                bitmap.as_mut_ptr(),
                self.edge,
                self.points.into(),
                f64::from(self.edge) / f64::from(self.side),
                self.weight,
            )
        };
        if !drawn || !tint(&mut bitmap, self.color) {
            return None;
        }
        Some(crate::raster::single_frame(bitmap))
    }
}

fn tint(bitmap: &mut RgbaImage, color: u32) -> bool {
    let [r, g, b, a] = color.to_be_bytes();
    let mut covered = false;
    for pixel in bitmap.pixels_mut() {
        let mask = pixel[3];
        covered |= mask != 0;
        let alpha = (u16::from(mask) * u16::from(a) + 127) / 255;
        pixel.0 = [r, g, b, alpha as u8];
    }
    covered
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_symbols_fall_back_and_template_pixels_follow_foreground_coverage() {
        let mut image = RgbaImage::new(3, 1);
        assert!(!tint(&mut image, 0x12345680));
        image.get_pixel_mut(1, 0).0 = [42, 30, 9, 128];
        image.get_pixel_mut(2, 0).0 = [255, 255, 255, 255];
        assert!(tint(&mut image, 0x12345680));
        assert_eq!(
            image.as_raw(),
            &[18, 52, 86, 0, 18, 52, 86, 64, 18, 52, 86, 128]
        );
    }
}
