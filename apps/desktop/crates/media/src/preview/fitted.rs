use super::{Phase, Viewer};
use fast_image_resize::{
    PixelType, Resizer,
    images::{Image, ImageRef},
};
use gpui::{App, Context, ImageId, Pixels, RenderImage, Size, Task, px};
use image::{Frame, RgbaImage};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Target {
    id: ImageId,
    width: u32,
    height: u32,
}

impl Target {
    fn for_view(image: &RenderImage, view: Size<Pixels>, scale: f32) -> Option<Self> {
        if image.frame_count() != 1 || !scale.is_finite() || scale <= 0. {
            return None;
        }
        let source = image.size(0);
        let width = source.width.0 as f32;
        let height = source.height.0 as f32;
        if width <= 0. || height <= 0. || view.width <= px(0.) || view.height <= px(0.) {
            return None;
        }
        let fit = scale * (f32::from(view.width) / width).min(f32::from(view.height) / height);
        if !(0.0..0.75).contains(&fit) {
            return None;
        }
        let width = (width * fit).round().max(1.) as u32;
        let height = (height * fit).round().max(1.) as u32;
        if u64::from(width) * u64::from(height) > 12 * 1024 * 1024 {
            return None;
        }
        Some(Self {
            id: image.id,
            width,
            height,
        })
    }

    fn render(self, image: &RenderImage) -> Option<Arc<RenderImage>> {
        let size = image.size(0);
        let pixels = PixelType::U8x4;
        let source = ImageRef::new(
            size.width.0.try_into().ok()?,
            size.height.0.try_into().ok()?,
            image.as_bytes(0)?,
            pixels,
        )
        .ok()?;
        let mut target = Image::new(self.width, self.height, pixels);
        Resizer::new().resize(&source, &mut target, None).ok()?;
        let bgra = RgbaImage::from_raw(self.width, self.height, target.into_vec())?;
        Some(Arc::new(RenderImage::new([Frame::new(bgra)])))
    }
}

#[derive(Default)]
pub(super) struct Fitted {
    target: Option<Target>,
    pending: Option<Task<()>>,
    frame: Option<Arc<RenderImage>>,
}

impl Fitted {
    pub(super) fn discard(&mut self, cx: &mut App) {
        if let Some(image) = self.frame.take() {
            cx.drop_image(image, None);
        }
        self.target = None;
    }
}

impl Viewer {
    pub fn image_ready(&self, scale: f32) -> bool {
        let Phase::Picture(image) = &self.phase else {
            return false;
        };
        self.zoom.measured.width > px(0.)
            && self.zoom.measured.height > px(0.)
            && self.fitted.pending.is_none()
            && self.fitted.target == Target::for_view(image, self.zoom.measured, scale)
    }

    pub(super) fn display_image(
        &mut self,
        original: Arc<RenderImage>,
        scale: f32,
        cx: &mut Context<Self>,
    ) -> Arc<RenderImage> {
        if self.zoom.factor != 1. || self.zoom.animating() {
            return original;
        }
        let target = Target::for_view(&original, self.zoom.measured, scale);
        if self.fitted.target == target {
            return self.fitted.frame.clone().unwrap_or(original);
        }
        if self.fitted.pending.is_some() {
            return original;
        }
        self.fitted.discard(cx);
        let Some(target) = target else {
            return original;
        };
        self.fitted.target = Some(target);
        let image = original.clone();
        self.fitted.pending = Some(desktop_ui::run(
            cx,
            async move { Ok(tokio::task::spawn_blocking(move || target.render(&image)).await?) },
            move |viewer, result, _| {
                viewer.fitted.pending = None;
                if viewer.fitted.target == Some(target) {
                    viewer.fitted.frame = result.ok().flatten();
                }
            },
        ));
        original
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::size;
    use image::Rgba;

    fn still(width: u32, height: u32) -> Arc<RenderImage> {
        Arc::new(RenderImage::new([Frame::new(RgbaImage::new(
            width, height,
        ))]))
    }

    #[test]
    fn downsampling_uses_the_display_scale_and_ignores_animation_and_upscaling() {
        let image = still(2560, 1640);
        let view = size(px(292.), px(201.));
        let fitted = Target::for_view(&image, view, 2.).unwrap();
        assert_eq!((fitted.width, fitted.height), (584, 374));
        let tall = Target::for_view(&image, size(px(600.), px(128.)), 1.).unwrap();
        assert_eq!((tall.width, tall.height), (200, 128));
        assert!(Target::for_view(&image, view, 0.).is_none());
        assert!(Target::for_view(&still(400, 300), view, 2.).is_none());
        let frame = Frame::new(RgbaImage::new(800, 800));
        let animation = RenderImage::new(vec![frame.clone(), frame]);
        assert!(Target::for_view(&animation, view, 1.).is_none());
    }

    #[test]
    fn thin_lines_retain_coverage_and_transparent_edges_do_not_bleed_into_the_color() {
        let stripe = RgbaImage::from_fn(96, 16, |x, _| {
            if x % 4 == 0 {
                Rgba([11, 61, 190, 255])
            } else {
                Rgba([220, 200, 8, 0])
            }
        });
        let image = RenderImage::new([Frame::new(stripe)]);
        let view = size(px(24.), px(4.));
        let target = Target::for_view(&image, view, 1.).unwrap();
        let display = target.render(&image).unwrap();
        let middle = &display.as_bytes(0).unwrap()[48..52];
        assert!((58..=70).contains(&middle[3]));
        assert!(middle[0] < 18 && middle[1].abs_diff(61) < 5 && middle[2] > 180);
        assert_eq!(image.size(0).width.0, 96);
        assert_eq!(&image.as_bytes(0).unwrap()[..4], &[11, 61, 190, 255]);
    }
}
