mod sizing;
use super::{Event, Events, Visible, attached, keyboard};
use crate::location;
use desktop_ui::{column, muted};
use gpui::{AnyElement, AnyWindowHandle, App, AsyncApp, Task, Window, canvas, prelude::*};
use gpui_component::{Sizable, WindowExt, button::Button};
use gtk::{glib, prelude::*};
use std::{
    cell::Cell,
    rc::{Rc, Weak},
};
use webkit2gtk::WebViewExt;

pub(super) struct Companion {
    host: Rc<gtk::Window>,
    sizing: Option<Rc<sizing::Frame>>,
    owner: Rc<Owner>,
    initial_show: Rc<Cell<bool>>,
    close: Option<glib::SignalHandlerId>,
    _pump: Rc<Task<()>>,
}

struct Owner {
    window: Cell<AnyWindowHandle>,
    app: AsyncApp,
}

impl Owner {
    fn focus(self: &Rc<Self>, host: &gtk::Window) {
        if !host.is_visible() {
            return;
        }
        host.hide();
        host.display().flush();
        let weak = Rc::downgrade(self);
        self.app
            .spawn(async move |cx| {
                if let Some(owner) = weak.upgrade() {
                    let _ = owner
                        .window
                        .get()
                        .update(cx, |_, window, _| window.activate_window());
                }
            })
            .detach();
    }
}

impl Companion {
    pub fn new(
        web: &webkit2gtk::WebView,
        events: &Events,
        window: &Window,
        cx: &App,
        pump: Rc<Task<()>>,
    ) -> Self {
        let host = Rc::new(gtk::Window::new(gtk::WindowType::Toplevel));
        let owner = Rc::new(Owner {
            window: Cell::new(window.window_handle()),
            app: cx.to_async(),
        });
        host.set_default_size(920, 640);
        let auto_show = events.plugin.is_none();
        let sizing = if auto_show {
            Some(sizing::Frame::mount(&host, web))
        } else {
            host.add(web);
            None
        };
        host.set_focus(Some(web));
        if auto_show {
            track_origin(&host, web, events.clone());
        } else {
            host.set_title(&title(None));
        }
        let close = host.connect_delete_event(|window, _| {
            window.hide();
            glib::Propagation::Stop
        });
        let weak = Rc::downgrade(&owner);
        keyboard::install(&host, events, move |host| {
            if let Some(owner) = weak.upgrade() {
                owner.focus(host);
            }
        });
        let presses = events.clone();
        web.connect_button_press_event(move |_, event| {
            if matches!(event.button(), 1 | 3) {
                presses.page_pressed();
            }
            glib::Propagation::Proceed
        });
        let events = events.clone();
        host.connect_focus_in_event(move |host, _| {
            if host.is_visible() {
                events.send(Event::PageFocused);
            }
            glib::Propagation::Proceed
        });
        Self {
            host,
            sizing,
            owner,
            initial_show: Rc::new(Cell::new(auto_show)),
            close: Some(close),
            _pump: pump,
        }
    }

    pub fn resize_viewport(&self, size: Option<crate::viewport::Dimensions>) {
        if let Some(sizing) = &self.sizing {
            sizing.resize(size);
        }
    }

    pub fn attach(&self, window: &Window) {
        self.owner.window.set(window.window_handle());
    }

    pub fn focus_host(&self) {
        if self.host.is_active() {
            self.owner.focus(&self.host);
        }
    }

    pub fn focus(&self) {
        self.initial_show.set(false);
        reveal(&self.host);
    }

    pub fn element(&self, cx: &App, attachment: Weak<AnyWindowHandle>) -> AnyElement {
        let host = Rc::downgrade(&self.host);
        column()
            .relative()
            .size_full()
            .gap_2()
            .items_center()
            .justify_center()
            .child(self.visibility(attachment.clone()))
            .child(muted(
                "On Wayland, this page opens in a separate window.",
                cx,
            ))
            .child(
                Button::new("show-webkit-window")
                    .label("Show Window")
                    .small()
                    .on_click(move |_, window, _| {
                        if let Some(host) = host.upgrade()
                            && attached(&attachment, window)
                        {
                            reveal(&host);
                        }
                    }),
            )
            .into_any_element()
    }

    fn visibility(&self, attachment: Weak<AnyWindowHandle>) -> AnyElement {
        let host = self.host.clone();
        let initial_show = self.initial_show.clone();
        canvas(
            |_, _, _| (),
            move |bounds, _, window, cx| {
                if !attached(&attachment, window)
                    || bounds.intersect(&window.content_mask().bounds).is_empty()
                {
                    return;
                }
                window.use_keyed_state(
                    ("webkit-wayland", Rc::as_ptr(&host) as usize),
                    cx,
                    |window, cx| {
                        if should_present(
                            &initial_show,
                            host.is_visible(),
                            window.is_window_active(),
                            window.has_focused_input(cx),
                        ) {
                            host.set_focus_on_map(false);
                            host.show_all();
                        }
                        Visible(host.clone(), attachment.clone())
                    },
                );
            },
        )
        .absolute()
        .inset_0()
        .into_any_element()
    }
}

impl Drop for Companion {
    fn drop(&mut self) {
        if let Some(handler) = self.close.take() {
            self.host.disconnect(handler);
        }
        self.host.hide();
        self.host.close();
    }
}

fn should_present(initial: &Cell<bool>, visible: bool, active: bool, editing: bool) -> bool {
    initial.take() && !visible && active && !editing
}

fn reveal(host: &gtk::Window) {
    host.set_focus_on_map(true);
    host.show_all();
    host.present();
}

fn track_origin(host: &Rc<gtk::Window>, web: &webkit2gtk::WebView, events: Events) {
    let update = move |host: &gtk::Window, web: &webkit2gtk::WebView| {
        let label = web
            .uri()
            .as_deref()
            .filter(|uri| !events.reflects_password(uri))
            .and_then(origin);
        host.set_title(&title(label.as_deref()));
    };
    update(host, web);
    let weak = Rc::downgrade(host);
    web.connect_uri_notify(move |web| {
        if let Some(host) = weak.upgrade() {
            update(&host, web);
        }
    });
}

fn origin(uri: &str) -> Option<String> {
    location::document(uri).map(|url| url.origin().ascii_serialization())
}

fn title(origin: Option<&str>) -> String {
    match origin {
        Some(value) => format!("{value} — Codevisor Rust Alpha"),
        None => "Codevisor Rust Alpha".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remounting_after_a_palette_action_never_covers_the_destination_window() {
        let initial = Cell::new(true);
        assert!(should_present(&initial, false, true, false));
        assert!(!should_present(&initial, false, true, false));
        for (visible, active, editing) in [
            (true, true, false),
            (false, false, false),
            (false, true, true),
        ] {
            let initial = Cell::new(true);
            assert!(!should_present(&initial, visible, active, editing));
            assert!(!should_present(&initial, false, true, false));
        }
        assert!(!should_present(&Cell::new(false), false, true, false));
    }

    #[test]
    fn companion_titles_identify_the_site_without_exposing_private_values() {
        assert_eq!(origin("https://user:secret@example.org/"), None);
        let label = origin("https://example.org:8043/path?token=private#fragment");
        assert_eq!(
            origin("http://ipv4-127-0-0-1.proxy.localhost:51130/").as_deref(),
            Some("http://127.0.0.1:51130")
        );
        assert_eq!(
            title(label.as_deref()),
            "https://example.org:8043 — Codevisor Rust Alpha"
        );
        assert_eq!(origin("file:///private/index.html"), None);
        assert_eq!(origin("about:blank"), None);
    }
}
