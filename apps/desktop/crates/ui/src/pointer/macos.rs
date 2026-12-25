use super::Spec;
use gpui::{App, Window};
use image::{ImageFormat, RgbaImage};
use objc2::{AnyThread, MainThreadMarker, rc::Retained};
use objc2_app_kit::{NSCursor, NSImage};
use objc2_foundation::{NSData, NSPoint, NSSize};

pub(super) struct Cursor(Retained<NSCursor>);

impl Cursor {
    pub(super) fn new(pixels: RgbaImage, spec: Spec, _: &Window, _: &mut App) -> Option<Self> {
        let _ = MainThreadMarker::new()?;
        let mut png = std::io::Cursor::new(Vec::new());
        pixels.write_to(&mut png, ImageFormat::Png).ok()?;
        let image = NSImage::initWithData(NSImage::alloc(), &NSData::from_vec(png.into_inner()))?;
        let points = |value: u32| f64::from(value) / f64::from(spec.density);
        image.setSize(NSSize::new(points(spec.width), points(spec.height)));
        let [x, y] = spec.hotspot;
        let hotspot = NSPoint::new(points(x), points(y));
        Some(Self(NSCursor::initWithImage_hotSpot(
            NSCursor::alloc(),
            &image,
            hotspot,
        )))
    }

    fn current(&self) -> bool {
        std::ptr::eq(&*NSCursor::currentCursor(), &*self.0)
    }

    pub(super) fn show(&self) {
        if !self.current() {
            self.0.set();
        }
    }
}

impl Drop for Cursor {
    fn drop(&mut self) {
        if self.current() {
            NSCursor::arrowCursor().set();
        }
    }
}
