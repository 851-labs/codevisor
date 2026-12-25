mod clock;

use super::{Event, Events, Visible, attached, keyboard};
use anyhow::Result;
use desktop_ui::x11;
use gpui::{AnyElement, AnyWindowHandle, App, Window, canvas, prelude::*};
use gtk::{gdk, glib, prelude::*};
use std::{
    cell::{Cell, RefCell},
    rc::{Rc, Weak},
    time::Instant,
};

pub(super) struct Embedded {
    child: Rc<x11::Child>,
    clock: RefCell<Weak<clock::Clock>>,
    host_press: Cell<Option<Instant>>,
    page_input: Cell<bool>,
}

impl Embedded {
    pub fn new(
        web: &webkit2gtk::WebView,
        events: &Events,
        window: &Window,
        cx: &mut App,
    ) -> Result<Rc<Self>> {
        let child = x11::Child::new(web, window, cx)?;
        let page = Rc::new(Self {
            clock: RefCell::default(),
            host_press: Cell::default(),
            child,
            page_input: Cell::new(false),
        });
        page.sync_input(0);
        let host = &page.child.host;
        let weak = Rc::downgrade(&page);
        host.connect_map(move |_| {
            if let Some(page) = weak.upgrade() {
                page.sync_input(0);
            }
        });
        let weak = Rc::downgrade(&page);
        host.connect_unmap(move |_| {
            if let Some(page) = weak.upgrade() {
                page.page_input.set(false);
            }
        });
        let weak = Rc::downgrade(&page);
        keyboard::install(host, events, move |_| {
            if let Some(page) = weak.upgrade() {
                page.focus_host();
            }
        });
        let weak = Rc::downgrade(&page);
        let events = events.clone();
        web.connect_button_press_event(move |web, event| {
            if let Some(page) = weak.upgrade() {
                if page
                    .clock
                    .borrow()
                    .upgrade()
                    .is_some_and(|clock| !clock.current(event.time()))
                {
                    return glib::Propagation::Proceed;
                }
                page.focus(web, event.time());
                if matches!(event.button(), 1 | 3) && !events.is_preview() {
                    events.page_pressed();
                } else {
                    events.send(Event::PageFocused);
                }
            }
            glib::Propagation::Proceed
        });
        Ok(page)
    }

    pub fn attach(&self, window: &Window) -> Result<()> {
        self.child.attach(window)
    }

    pub fn current_press(&self, at: Instant) -> bool {
        self.host_press.get().is_none_or(|host| host < at)
    }

    pub fn focus_host(&self) {
        if !self.page_input.replace(false) {
            return;
        }
        self.child.host.set_focus(None::<&gtk::Widget>);
        self.sync_input(0);
        self.child.focus_parent();
        self.child.host.display().flush();
    }

    pub fn focus(&self, web: &webkit2gtk::WebView, time: u32) {
        self.page_input.set(true);
        web.grab_focus();
        self.sync_input(time);
    }

    fn sync_input(&self, time: u32) {
        let Some(child) = self.child.host.window() else {
            return;
        };
        let enabled = self.page_input.get();
        keyboard_events(&child, enabled);
        if let Some(page) = self.child.host.child().and_then(|web| web.window())
            && page != child
        {
            keyboard_events(&page, enabled);
        }
        if enabled && child.is_viewable() {
            child.focus(time);
        }
        child.display().flush();
    }

    pub fn viewport_scale(&self, window: &Window) -> f32 {
        scale(&self.child.host, window)
    }

    pub fn element(self: &Rc<Self>, attachment: Weak<AnyWindowHandle>) -> AnyElement {
        let host = self.child.host.clone();
        let page = Rc::downgrade(self);
        canvas(
            |_, _, _| (),
            move |bounds, _, win, cx| {
                if !attached(&attachment, win) {
                    return;
                }
                let bounds = bounds.intersect(&win.content_mask().bounds);
                if bounds.is_empty() {
                    host.hide();
                    return;
                }
                let page = page.clone();
                let clock = clock::Clock::for_frame(win, cx);
                if let Some(page) = page.upgrade() {
                    page.clock.replace(Rc::downgrade(&clock));
                }
                win.on_mouse_event(move |_: &gpui::MouseDownEvent, phase, _, _| {
                    if phase.capture()
                        && let Some(page) = page.upgrade()
                    {
                        clock.host();
                        page.host_press.set(Some(Instant::now()));
                        page.focus_host();
                    }
                });
                let scale = scale(&host, win);
                let pixel = |v: gpui::Pixels| (f32::from(v) * scale).round() as i32;
                win.use_keyed_state(("webkit", Rc::as_ptr(&host) as usize), cx, |_, _| {
                    Visible(host.clone(), attachment.clone())
                });
                if let Some(window) = host.window() {
                    let width = pixel(bounds.size.width).max(1);
                    let height = pixel(bounds.size.height).max(1);
                    host.resize(width, height);
                    window.move_resize(pixel(bounds.left()), pixel(bounds.top()), width, height);
                    host.show_all();
                }
            },
        )
        .size_full()
        .into_any_element()
    }
}

fn scale(host: &gtk::Window, win: &Window) -> f32 {
    win.scale_factor() / host.scale_factor() as f32
}

fn keyboard_events(window: &gdk::Window, enabled: bool) {
    let current = window.events();
    let mut flags = current;
    flags.set(
        gdk::EventMask::KEY_PRESS_MASK | gdk::EventMask::KEY_RELEASE_MASK,
        enabled,
    );
    if flags != current {
        window.set_events(flags);
    }
}
