use crate::viewport::Dimensions;
use gtk::{OverlaySignals, gdk::Rectangle, glib, prelude::*};
use std::{cell::Cell, rc::Rc};
use webkit2gtk::{WebView, WebViewExt};

pub(super) struct Frame {
    overlay: gtk::Overlay,
    message: gtk::Label,
    web: glib::WeakRef<WebView>,
    target: Cell<Option<Dimensions>>,
    queued: Cell<bool>,
}

impl Frame {
    pub fn mount(host: &gtk::Window, web: &WebView) -> Rc<Self> {
        let overlay = gtk::Overlay::new();
        overlay.add(&gtk::DrawingArea::new());
        let message = gtk::Label::new(Some("Enlarge this window or choose smaller dimensions."));
        message.set_no_show_all(true);
        message.set_line_wrap(true);
        overlay.add_overlay(&message);
        overlay.add_overlay(web);
        web.set_no_show_all(true);
        web.show();
        host.add(&overlay);
        let this = Rc::new(Self {
            overlay,
            message,
            web: web.downgrade(),
            target: Cell::new(None),
            queued: Cell::new(false),
        });
        let weak = Rc::downgrade(&this);
        this.overlay
            .connect_get_child_position(move |overlay, child| {
                let frame = weak.upgrade()?;
                if !child.is::<WebView>() {
                    return None;
                }
                let target = frame.target.get()?;
                let w = overlay.allocated_width();
                let h = overlay.allocated_height();
                let fit = target.fit(w as f32, h as f32, 1.)?;
                let width = i32::from(fit.width);
                let height = i32::from(fit.height);
                Some(Rectangle::new(
                    (w - width) / 2,
                    (h - height) / 2,
                    width,
                    height,
                ))
            });
        let weak = Rc::downgrade(&this);
        this.overlay.connect_size_allocate(move |_, _| {
            if let Some(frame) = weak.upgrade()
                && frame.target.get().is_some()
                && !frame.queued.replace(true)
            {
                let pending = Rc::downgrade(&frame);
                glib::idle_add_local_once(move || {
                    if let Some(frame) = pending.upgrade() {
                        frame.queued.set(false);
                        frame.apply();
                    }
                });
            }
        });
        this
    }

    pub fn resize(&self, size: Option<Dimensions>) {
        self.target.set(size);
        self.apply();
        self.overlay.queue_resize();
    }

    fn apply(&self) {
        let Some(web) = self.web.upgrade() else {
            return;
        };
        let Some(size) = self.target.get() else {
            self.message.hide();
            web.show();
            return;
        };
        let Some(fit) = size.fit(
            self.overlay.allocated_width() as f32,
            self.overlay.allocated_height() as f32,
            1.,
        ) else {
            web.hide();
            self.message.show();
            return;
        };
        self.message.hide();
        if (web.zoom_level() - fit.zoom).abs() > 1e-7 {
            web.set_zoom_level(fit.zoom);
        }
        web.show();
    }
}
