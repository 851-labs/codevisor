mod content;

use super::{Menu, Subject};
use content::Content;
use gpui::{
    App, Context, DismissEvent, ParentElement, Pixels, Point, Styled, Window, canvas, point, px,
};
use gpui_component::menu::PopupMenu;
use objc2::{MainThreadMarker, rc::Retained};
use objc2_app_kit::NSView;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{cell::Cell, ffi::c_void, rc::Rc};

type Anchor = Rc<Cell<Option<Point<Pixels>>>>;

pub(super) fn anchor<E: ParentElement>(line: E) -> (E, Anchor) {
    let anchor = Anchor::default();
    let position = anchor.clone();
    let frame = canvas(
        |_, _, _| (),
        move |bounds, _, _, _| {
            position.set(Some(point(bounds.left(), bounds.bottom() - px(1.))));
        },
    )
    .absolute()
    .inset_0();
    (line.child(frame), anchor)
}

unsafe extern "C" {
    fn codevisor_sidebar_menu(view: *mut c_void, x: f64, y: f64, bytes: *const u8, len: u64)
    -> u64;
}

fn view(window: &Window) -> Option<Retained<NSView>> {
    MainThreadMarker::new()?;
    let handle = HasWindowHandle::window_handle(window).ok()?;
    let RawWindowHandle::AppKit(view) = handle.as_raw() else {
        return None;
    };
    unsafe { Retained::retain(view.ns_view.cast::<NSView>().as_ptr()) }
}

impl Menu {
    pub(super) fn native_sidebar(
        &self,
        subject: &Subject,
        anchor: &Anchor,
        window: &mut Window,
        cx: &mut Context<PopupMenu>,
    ) -> bool {
        let Some(owner) = self.0.upgrade() else {
            return false;
        };
        let desk = owner.read(cx);
        if desk.context_menu.is_some() {
            return true;
        }
        let Some(view) = view(window) else {
            return false;
        };
        let position = if window.last_input_was_keyboard() {
            let Some(at) = anchor.get() else {
                return false;
            };
            at
        } else {
            window.mouse_position()
        };
        let extended = window.modifiers().alt;
        let Some(content) = Content::build(self, subject, desk, extended, cx) else {
            return false;
        };
        let Some(data) = content.encode() else {
            return false;
        };
        let original = desk.destination();
        let subject = subject.clone();
        let menu = self.clone();
        let popup = cx.entity();
        self.cover_browser(cx);
        window
            .spawn(cx, async move |cx| {
                let valid = |cx: &App| {
                    let Some(owner) = menu.0.upgrade() else {
                        return false;
                    };
                    let desk = owner.read(cx);
                    desk.context_menu == Some(popup.entity_id())
                        && desk.destination() == original
                        && Content::build(&menu, &subject, desk, extended, cx)
                            .is_some_and(|fresh| content.matches(&fresh))
                };
                let ready = cx.update(|_, cx| valid(cx)).unwrap_or(false);
                let tag = if ready {
                    unsafe {
                        codevisor_sidebar_menu(
                            Retained::as_ptr(&view).cast_mut().cast(),
                            f32::from(position.x).into(),
                            f32::from(position.y).into(),
                            data.as_ptr(),
                            data.len() as u64,
                        )
                    }
                } else {
                    1
                };
                let _ = cx.update(|window, cx| {
                    let current = tag >= 2 && valid(cx);
                    popup.update(cx, |_, cx| cx.emit(DismissEvent));
                    if current {
                        content.invoke(tag, window, cx);
                    }
                    window.refresh();
                });
            })
            .detach();
        true
    }
}
