use super::{Phase, Viewer};
use fast_image_resize::{
    PixelType, Resizer,
    images::{Image, ImageRef},
};
use gpui::{App, Context, ImageId, Pixels, RenderImage, Size, Task, px};
use gpui_component::ActiveTheme;
use image::{Frame, RgbaImage};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Target {
    id: ImageId,
    width: u32,
    height: u32,
    background: Option<u32>,
}

impl Target {
    fn for_view(
        image: &RenderImage,
        view: Size<Pixels>,
        scale: f32,
        background: Option<u32>,
    ) -> Option<Self> {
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
        if !fit.is_finite() || fit <= 0. || (background.is_none() && fit >= 0.75) {
            return None;
        }
        let width = (width * fit).round().max(1.) as u32;
        let height = (height * fit).round().max(1.) as u32;
        let pixels = u64::from(width) * u64::from(height);
        if pixels > 12 * 1024 * 1024 || (fit >= 0.75 && pixels > 4 * 1024 * 1024) {
            return None;
        }
        Some(Self {
            id: image.id,
            width,
            height,
            background,
        })
    }

    fn render(self, image: &RenderImage) -> Option<Arc<RenderImage>> {
        let size = image.size(0);
        #[cfg(target_os = "macos")]
        if let Some(background) = self.background {
            return self.native_image(image, background);
        }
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

    #[cfg(target_os = "macos")]
    fn native_image(self, image: &RenderImage, background: u32) -> Option<Arc<RenderImage>> {
        unsafe extern "C" {
            fn cv_fit_image(
                src: *const u8,
                length: usize,
                width: u32,
                height: u32,
                out: *mut u8,
                capacity: usize,
                w: u32,
                h: u32,
                rgba: u32,
            ) -> bool;
        }
        let size = image.size(0);
        let source = image.as_bytes(0)?;
        let mut pixels = RgbaImage::new(self.width, self.height);
        let ok = unsafe {
            cv_fit_image(
                source.as_ptr(),
                source.len(),
                size.width.0.try_into().ok()?,
                size.height.0.try_into().ok()?,
                pixels.as_mut_ptr(),
                pixels.len(),
                self.width,
                self.height,
                background,
            )
        };
        ok.then(|| desktop_ui::raster::single_frame(pixels))
    }
}

#[derive(Default)]
pub(super) struct Fitted {
    target: Option<Target>,
    pending: Option<Task<()>>,
    frame: Option<Arc<RenderImage>>,
}

impl Fitted {
    fn ready_for(
        &self,
        image: &RenderImage,
        measured: Size<Pixels>,
        scale: f32,
        background: Option<u32>,
    ) -> bool {
        measured.width > px(0.)
            && measured.height > px(0.)
            && self.pending.is_none()
            && self.target == Target::for_view(image, measured, scale, background)
    }

    pub(super) fn has_display_image(&self) -> bool {
        self.target.is_none() || self.frame.is_some()
    }

    pub(super) fn discard(&mut self, cx: &mut App) {
        if let Some(image) = self.frame.take() {
            cx.drop_image(image, None);
        }
        self.target = None;
    }
}

impl Viewer {
    fn image_background(&self, cx: &App) -> Option<u32> {
        if cfg!(target_os = "macos")
            && !self.zoom.lightbox
            && self.request.kind == super::Kind::Image
        {
            let color = cx.theme().background.to_rgb();
            let bytes = [color.r, color.g, color.b, 1.].map(|v| (v * 255.).round() as u8);
            return Some(u32::from_be_bytes(bytes));
        }
        None
    }

    pub fn image_ready(&self, scale: f32, cx: &App) -> bool {
        let Phase::Picture { image, .. } = &self.phase else {
            return false;
        };
        self.fitted
            .ready_for(image, self.zoom.measured, scale, self.image_background(cx))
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
        let target = Target::for_view(
            &original,
            self.zoom.measured,
            scale,
            self.image_background(cx),
        );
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
    fn a_frame_waits_for_measurement_and_the_fit_for_this_image_and_scale() {
        let image = still(128, 64);
        let viewport = size(px(32.), px(16.));
        let mut fit = Fitted::default();
        assert!(!fit.ready_for(&image, Size::default(), 1., None));
        assert!(!fit.ready_for(&image, viewport, 1., None));
        assert!(fit.ready_for(&image, size(px(128.), px(64.)), 1., None));
        assert!(fit.has_display_image());

        let target = Target::for_view(&image, viewport, 1., None).unwrap();
        fit.target = Some(target);
        fit.pending = Some(Task::ready(()));
        assert!(!fit.ready_for(&image, viewport, 1., None));
        fit.pending = None;
        assert!(!fit.has_display_image());
        fit.frame = target.render(&image);
        assert!(fit.has_display_image());
        assert!(fit.ready_for(&image, viewport, 1., None));
        assert!(!fit.ready_for(&image, viewport, 2., None));
        assert!(!fit.ready_for(&still(128, 64), viewport, 1., None));
    }

    #[test]
    fn downsampling_uses_the_display_scale_and_ignores_animation_and_upscaling() {
        let image = still(2560, 1640);
        let view = size(px(292.), px(201.));
        let fitted = Target::for_view(&image, view, 2., None).unwrap();
        assert_eq!((fitted.width, fitted.height), (584, 374));
        let tall = Target::for_view(&image, size(px(600.), px(128.)), 1., None).unwrap();
        assert_eq!((tall.width, tall.height), (200, 128));
        assert!(Target::for_view(&image, view, 0., None).is_none());
        assert!(Target::for_view(&still(400, 300), view, 2., None).is_none());
        let frame = Frame::new(RgbaImage::new(800, 800));
        let animation = RenderImage::new(vec![frame.clone(), frame]);
        assert!(Target::for_view(&animation, view, 1., None).is_none());
    }

    #[test]
    fn fitted_file_images_follow_view_scale_appearance_and_the_pixel_budget() {
        let photo = still(256, 256);
        let view = size(px(750.), px(768.));
        let light = Some(0xffffffff);
        let dark = Some(0x21222dff);
        let target = Target::for_view(&photo, view, 2., light).unwrap();
        assert_eq!((target.width, target.height), (1500, 1500));
        let fitted = Fitted {
            target: Some(target),
            ..Fitted::default()
        };
        assert!(fitted.ready_for(&photo, view, 2., light));
        assert!(!fitted.ready_for(&photo, view, 2., dark));
        assert!(!fitted.ready_for(&photo, view, 1., light));
        assert!(Target::for_view(&photo, size(px(2049.), px(2100.)), 1., light).is_none());
        assert!(Target::for_view(&photo, view, f32::NAN, light).is_none());
        assert!(Target::for_view(&photo, view, 2., None).is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn file_fit_composites_over_the_pane_and_keeps_original_colors_for_zoom() {
        let pixels = RgbaImage::from_raw(2, 1, vec![236, 105, 27, 255, 50, 100, 150, 0]).unwrap();
        let image = desktop_ui::raster::single_frame(pixels);
        let view = size(px(2.), px(1.));
        let target = Target::for_view(&image, view, 1., Some(0x21222dff)).unwrap();
        let fit = target.render(&image).unwrap();
        assert_eq!(
            fit.as_bytes(0).unwrap(),
            &[27, 105, 236, 255, 45, 34, 33, 255]
        );
        assert_eq!(&image.as_bytes(0).unwrap()[4..], &[150, 100, 50, 0]);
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
        let target = Target::for_view(&image, view, 1., None).unwrap();
        let display = target.render(&image).unwrap();
        let middle = &display.as_bytes(0).unwrap()[48..52];
        assert!((58..=70).contains(&middle[3]));
        assert!(middle[0] < 18 && middle[1].abs_diff(61) < 5 && middle[2] > 180);
        assert_eq!(image.size(0).width.0, 96);
        assert_eq!(&image.as_bytes(0).unwrap()[..4], &[11, 61, 190, 255]);
    }
}
