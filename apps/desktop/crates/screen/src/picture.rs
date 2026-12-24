use gpui::{App, RenderImage};
use image::RgbaImage;
use std::sync::Arc;

pub struct Picture {
    pub timing: Option<crate::metrics::Decoded>,
    pub width: u32,
    pub height: u32,
    pub turns: u8,
    pub stripes: Vec<Arc<RenderImage>>,
}

impl Picture {
    pub(crate) fn release_replaced(&self, next: Option<&Self>, cx: &mut App) {
        for stripe in &self.stripes {
            if !next.is_some_and(|p| p.stripes.iter().any(|image| Arc::ptr_eq(stripe, image))) {
                cx.drop_image(stripe.clone(), None);
            }
        }
    }

    pub fn single(image: image::RgbaImage) -> Self {
        Self {
            timing: None,
            width: image.width(),
            height: image.height(),
            turns: 0,
            stripes: vec![render_image(image)],
        }
    }
}

pub fn render_image(bgra: image::RgbaImage) -> Arc<RenderImage> {
    Arc::new(RenderImage::new([image::Frame::new(bgra)]))
}

pub(crate) fn turned_image(image: &Arc<RenderImage>, turns: u8) -> Arc<RenderImage> {
    if turns.is_multiple_of(4) {
        return image.clone();
    }
    let dims = image.size(0);
    let (w, h) = (dims.width.0 as usize, dims.height.0 as usize);
    let input = image
        .as_bytes(0)
        .expect("screen image has one frame")
        .as_chunks::<4>()
        .0;
    let mut output = if turns % 4 == 2 {
        RgbaImage::from_raw(w as u32, h as u32, input.as_flattened().to_vec()).unwrap()
    } else {
        let mut output = RgbaImage::new(h as u32, w as u32);
        transpose(input, w, h, turns % 4 == 1, output.as_chunks_mut::<4>().0);
        output
    };
    if turns % 4 == 2 {
        output.as_chunks_mut::<4>().0.reverse();
    }
    render_image(output)
}

fn transpose(input: &[[u8; 4]], w: usize, h: usize, clockwise: bool, output: &mut [[u8; 4]]) {
    const BAND: usize = 32;
    for (band, rows) in input.chunks(w * BAND).enumerate() {
        let height = rows.len() / w;
        let offset = band * BAND;
        for (x, target) in output.chunks_exact_mut(h).enumerate() {
            if clockwise {
                let mut src = x;
                for dst in target[h - offset - height..h - offset].iter_mut().rev() {
                    *dst = rows[src];
                    src += w;
                }
            } else {
                let mut src = w - 1 - x;
                for dst in &mut target[offset..offset + height] {
                    *dst = rows[src];
                    src += w;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgba, imageops};

    #[test]
    fn all_quarter_turns_preserve_every_pixel_in_partial_bands_and_single_rows() {
        for (w, h) in [(1, 7), (15, 1), (97, 128), (42, 65), (2, 2), (151, 73)] {
            let pixels =
                RgbaImage::from_fn(w, h, |x, y| Rgba([x as u8, y as u8, 127, (x + y) as u8]));
            let source = render_image(pixels.clone());
            assert!(Arc::ptr_eq(&source, &turned_image(&source, 4)));
            for (i, expected) in [
                imageops::rotate90(&pixels),
                imageops::rotate180(&pixels),
                imageops::rotate270(&pixels),
            ]
            .into_iter()
            .enumerate()
            {
                let actual = turned_image(&source, i as u8 + 1);
                assert_eq!(actual.size(0).width.0 as u32, expected.width());
                assert_eq!(actual.size(0).height.0 as u32, expected.height());
                assert_eq!(actual.as_bytes(0).unwrap(), expected.as_raw());
            }
        }
    }
}
