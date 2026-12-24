use gpui::{AnyElement, AnyWindowHandle, App, Focusable, Global, IntoElement, NativeView, Window};
use std::{
    cell::RefCell,
    rc::{Rc, Weak},
};

struct Attached {
    host: AnyWindowHandle,
    view: NativeView,
}

#[derive(Default)]
struct Registry(Vec<Weak<RefCell<Option<Attached>>>>);

impl Global for Registry {}

pub struct EmbeddedView(Rc<RefCell<Option<Attached>>>);

impl EmbeddedView {
    pub fn new(view: NativeView, window: &Window, cx: &mut App) -> Self {
        let slot = Self(Rc::default());
        let registry = cx.default_global::<Registry>();
        registry.0.retain(|item| item.strong_count() > 0);
        registry.0.push(Rc::downgrade(&slot.0));
        slot.attach(view, window);
        slot
    }

    pub fn attach(&self, view: NativeView, window: &Window) {
        self.0.replace(Some(Attached {
            host: window.window_handle(),
            view,
        }));
    }

    pub fn detach(&self) {
        self.0.take();
    }

    pub fn focus(&self, window: &mut Window, cx: &mut App) {
        let handle = self
            .0
            .borrow()
            .as_ref()
            .filter(|entry| entry.host == window.window_handle())
            .map(|entry| entry.view.focus_handle(cx));
        if let Some(handle) = handle {
            window.focus(&handle, cx);
        }
    }

    pub fn element(&self) -> AnyElement {
        self.0
            .borrow()
            .as_ref()
            .map(|entry| entry.view.clone().into_any_element())
            .unwrap_or_else(|| gpui::Empty.into_any_element())
    }
}

pub(super) fn release(window: &Window, cx: &App) {
    let Some(items) = cx.try_global::<Registry>() else {
        return;
    };
    let host = window.window_handle();
    let released: Vec<_> = items
        .0
        .iter()
        .filter_map(Weak::upgrade)
        .filter_map(|slot| slot.borrow_mut().take_if(|entry| entry.host == host))
        .collect();
    drop(released);
}
