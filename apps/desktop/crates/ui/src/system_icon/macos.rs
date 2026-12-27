use super::SystemIcon;
use gpui::{App, Global, Hsla, RenderImage, Window};
use image::RgbaImage;
use std::{
    collections::HashMap,
    ffi::{CString, c_char},
    sync::Arc,
};

const MAX_EDGE: u32 = 192;
const MAX_ICONS: usize = 512;

unsafe extern "C" {
    fn CVDrawSystemIcon(
        name: *const c_char,
        pixels: *mut u8,
        edge: u32,
        points: f64,
        scale: f64,
        weight: u16,
        natural: bool,
    ) -> bool;
    fn CVDrawFolderIcon(pixels: *mut u8, edge: u32, scale: f64) -> bool;
}

#[derive(Hash, PartialEq, Eq, Clone, Copy)]
struct Key {
    edge: u32,
    artwork: Artwork,
}

#[derive(Hash, PartialEq, Eq, Clone, Copy)]
enum Artwork {
    Symbol(Symbol),
    Folder { scale_bits: u32 },
}

#[derive(Hash, PartialEq, Eq, Clone, Copy)]
struct Symbol {
    name: &'static str,
    side: u8,
    point_bits: u32,
    natural: bool,
    weight: u16,
    color: u32,
}

#[derive(Default)]
struct IconCache(HashMap<Key, Option<Arc<RenderImage>>>);

impl Global for IconCache {}

pub(super) fn render(
    icon: &SystemIcon,
    color: Hsla,
    window: &Window,
    cx: &mut App,
) -> Option<Arc<RenderImage>> {
    let edge = (f32::from(icon.side) * window.scale_factor()).round() as u32;
    let (side, points) = icon.raster(edge);
    let artwork = Artwork::Symbol(Symbol {
        name: icon.name,
        side,
        point_bits: points.to_bits(),
        natural: icon.sizing != super::Sizing::Fit,
        weight: icon.weight.0 as u16,
        color: color.to_rgb().into(),
    });
    cached(Key { edge, artwork }, cx)
}

pub(super) fn folder(size: f32, scale: f32, cx: &mut App) -> Option<Arc<RenderImage>> {
    if size <= 0. || scale <= 0. {
        return None;
    }
    let edge = (size * scale).round() as u32;
    let artwork = Artwork::Folder {
        scale_bits: scale.to_bits(),
    };
    cached(Key { edge, artwork }, cx)
}

fn cached(key: Key, cx: &mut App) -> Option<Arc<RenderImage>> {
    if !(1..=MAX_EDGE).contains(&key.edge) {
        return None;
    }
    let cache = &mut cx.default_global::<IconCache>().0;
    if let Some(hit) = cache.get(&key) {
        return hit.clone();
    }
    if cache.len() >= MAX_ICONS {
        let old = std::mem::take(cache);
        cx.defer(move |cx| {
            for image in old.into_values().flatten() {
                cx.drop_image(image, None);
            }
        });
    }
    let icon = key.draw();
    cx.default_global::<IconCache>().0.insert(key, icon.clone());
    icon
}

impl Key {
    fn draw(self) -> Option<Arc<RenderImage>> {
        let mut bitmap = RgbaImage::new(self.edge, self.edge);
        let drawn = match self.artwork {
            Artwork::Symbol(symbol) => symbol.draw(&mut bitmap),
            Artwork::Folder { scale_bits } => draw_folder(&mut bitmap, f32::from_bits(scale_bits)),
        };
        drawn.then(|| crate::raster::single_frame(bitmap))
    }
}

impl Symbol {
    fn draw(self, bitmap: &mut RgbaImage) -> bool {
        let Ok(name) = CString::new(self.name) else {
            return false;
        };
        let edge = bitmap.width();
        let drawn = unsafe {
            CVDrawSystemIcon(
                name.as_ptr(),
                bitmap.as_mut_ptr(),
                edge,
                f32::from_bits(self.point_bits).into(),
                f64::from(edge) / f64::from(self.side),
                self.weight,
                self.natural,
            )
        };
        drawn && tint(bitmap, self.color)
    }
}

fn draw_folder(bitmap: &mut RgbaImage, scale: f32) -> bool {
    let edge = bitmap.width();
    let drawn = unsafe { CVDrawFolderIcon(bitmap.as_mut_ptr(), edge, scale.into()) };
    drawn && unpremultiply(bitmap)
}

fn unpremultiply(bitmap: &mut RgbaImage) -> bool {
    let mut covered = false;
    for pixel in bitmap.pixels_mut() {
        let alpha = u16::from(pixel[3]);
        if alpha == 0 {
            pixel.0 = [0; 4];
            continue;
        }
        covered = true;
        if alpha == 255 {
            continue;
        }
        for channel in &mut pixel.0[..3] {
            let straight = (u16::from(*channel) * 255 + alpha / 2) / alpha;
            *channel = straight.min(255) as u8;
        }
    }
    covered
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
    fn folder_art_preserves_color_and_unpremultiplies_partial_coverage() {
        let mut image = RgbaImage::new(4, 1);
        image.get_pixel_mut(0, 0).0 = [8, 10, 9, 0];
        assert!(!unpremultiply(&mut image));
        image.get_pixel_mut(1, 0).0 = [14, 38, 60, 64];
        image.get_pixel_mut(2, 0).0 = [96, 176, 240, 255];
        image.get_pixel_mut(3, 0).0 = [2, 1, 0, 1];
        assert!(unpremultiply(&mut image));
        assert_eq!(
            image.as_raw(),
            &[
                0, 0, 0, 0, 56, 151, 239, 64, 96, 176, 240, 255, 255, 255, 0, 1
            ]
        );
    }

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
