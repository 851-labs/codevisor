#[path = "linux/offer.rs"]
mod offer;
#[cfg(test)]
#[path = "linux/tests.rs"]
mod tests;
#[path = "linux/transfer.rs"]
mod transfer;

use desktop_core::{WorkspaceFile, download_name};
use gpui::{
    AnyWindowHandle, App, Bounds, Context, CursorStyle, Div, Entity, KeystrokeEvent, MouseButton,
    MouseUpEvent, Pixels, Point, Subscription, Window, prelude::*,
};
use offer::Offer;

pub struct Export {
    source: AnyWindowHandle,
    file: WorkspaceFile,
    offer: Option<Offer>,
    _keys: Subscription,
}

impl Export {
    pub fn begin(file: &WorkspaceFile, window: &Window, cx: &mut App) -> Option<Entity<Self>> {
        desktop_ui::x11::window_id(window).ok()?;
        if !download_name::is_portable_component(file.name()) || !file.available() {
            return None;
        }
        Some(cx.new(|cx| {
            let keys = cx.listener(Self::key);
            Self {
                source: window.window_handle(),
                file: file.clone(),
                offer: None,
                _keys: cx.intercept_keystrokes(keys),
            }
        }))
    }

    pub fn track(this: &Entity<Self>, preview: Div) -> Div {
        let handle = this.downgrade();
        let move_handle = handle.clone();
        let release = move |event: &MouseUpEvent, window: &mut Window, cx: &mut App| {
            if event.button == MouseButton::Left {
                let _ = handle.update(cx, |this, cx| this.release(event.position, window, cx));
            }
        };
        preview
            .on_drag_move::<WorkspaceFile>(move |event, window, cx| {
                let _ = move_handle
                    .update(cx, |this, cx| this.motion(event.event.position, window, cx));
            })
            .capture_any_mouse_up(release.clone())
            .on_mouse_up_out(MouseButton::Left, release)
    }

    fn key(&mut self, event: &KeystrokeEvent, window: &mut Window, cx: &mut Context<Self>) {
        if event.keystroke.key == "escape"
            && self.source == window.window_handle()
            && cx.stop_active_drag(window)
        {
            self.offer = None;
            window.prevent_default();
            cx.stop_propagation();
        }
    }

    fn outside(&self, point: Point<Pixels>, window: &Window) -> bool {
        self.source == window.window_handle()
            && !Bounds::new(Point::default(), window.viewport_size()).contains(&point)
            && self.file.available()
    }

    fn motion(&mut self, point: Point<Pixels>, window: &mut Window, cx: &mut Context<Self>) {
        if !self.outside(point, window) {
            if self.offer.take().is_some() {
                cx.set_active_drag_cursor_style(CursorStyle::ClosedHand, window);
            }
            return;
        }
        if self.offer.is_none() {
            self.offer = Offer::begin(cx);
        }
        let Some(offer) = &mut self.offer else { return };
        let cursor = if offer.motion() {
            CursorStyle::DragCopy
        } else {
            CursorStyle::OperationNotAllowed
        };
        if cx.active_drag_cursor_style() != Some(cursor) {
            cx.set_active_drag_cursor_style(cursor, window);
        }
    }

    fn release(&mut self, point: Point<Pixels>, window: &Window, cx: &mut Context<Self>) {
        if let Some(mut offer) = self.offer.take()
            && self.outside(point, window)
            && cx.has_active_drag()
            && offer.take_destination()
        {
            transfer::send(self.file.clone(), offer, self.source, cx);
        }
    }
}

struct DropTarget<T>(Option<T>);

impl<T> Default for DropTarget<T> {
    fn default() -> Self {
        Self(None)
    }
}

impl<T: PartialEq> DropTarget<T> {
    fn motion(&mut self, target: T) {
        self.0 = Some(target);
    }

    fn take_matching(&mut self, target: Option<T>) -> bool {
        self.0
            .take()
            .is_some_and(|previous| Some(previous) == target)
    }
}
