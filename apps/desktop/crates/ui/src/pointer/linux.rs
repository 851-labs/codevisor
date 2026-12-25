use super::Spec;
use crate::x11;
use gpui::{App, Task, Window};
use gtk::{
    gdk,
    gdk_pixbuf::{Colorspace, Pixbuf},
    glib::Bytes,
};
use image::RgbaImage;
use std::rc::Rc;

pub(super) struct Cursor {
    parent: gdk::Window,
    cursor: gdk::Cursor,
    _pump: Rc<Task<()>>,
}

impl Cursor {
    pub(super) fn new(
        pixels: RgbaImage,
        spec: Spec,
        window: &Window,
        cx: &mut App,
    ) -> Option<Self> {
        let xid = x11::window_id(window).ok()?;
        let pump = x11::pump(cx).ok()?;
        let display = gdk::Display::default()?;
        let parent = x11::parent_window(xid, &display).ok()?;
        if !display.supports_cursor_color() || !display.supports_cursor_alpha() {
            return None;
        }
        let data = Bytes::from_owned(pixels.into_raw());
        let width = spec.width as i32;
        let image = Pixbuf::from_bytes(
            &data,
            Colorspace::Rgb,
            true,
            8,
            width,
            spec.height as i32,
            width * 4,
        );
        let [x, y] = spec.hotspot;
        let cursor = gdk::Cursor::from_pixbuf(&display, &image, x as i32, y as i32);
        Some(Self {
            parent,
            cursor,
            _pump: pump,
        })
    }

    fn current(&self) -> bool {
        self.parent.cursor().as_ref() == Some(&self.cursor)
    }

    pub(super) fn show(&self) {
        if !self.parent.is_destroyed() && !self.current() {
            self.parent.set_cursor(Some(&self.cursor));
            self.parent.display().flush();
        }
    }
}

impl Drop for Cursor {
    fn drop(&mut self) {
        if !self.parent.is_destroyed() && self.current() {
            self.parent.set_cursor(None);
            self.parent.display().flush();
        }
    }
}
