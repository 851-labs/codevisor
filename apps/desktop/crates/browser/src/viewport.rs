mod controls;
mod frame;
mod size;

use crate::{
    BrowserPane,
    platform::{Action, WebView},
};
use gpui::{App, Context, Entity, Focusable, Window, prelude::*};
use gpui_component::input::InputState;
pub(crate) use size::Dimensions;
use std::{cell::Cell, rc::Rc};

pub(super) struct Viewport {
    size: Dimensions,
    width: Entity<InputState>,
    height: Entity<InputState>,
    invalid: bool,
    zoom: Rc<Cell<Option<f64>>>,
}

impl Viewport {
    fn new(window: &mut Window, cx: &mut Context<BrowserPane>) -> Self {
        let size = Dimensions::PHONE;
        let mut field =
            |edge: u16| cx.new(|cx| InputState::new(window, cx).default_value(edge.to_string()));
        Self {
            size,
            width: field(size.width),
            height: field(size.height),
            invalid: false,
            zoom: Default::default(),
        }
    }

    pub(super) fn focused(&self, window: &Window, cx: &App) -> bool {
        [&self.width, &self.height]
            .iter()
            .any(|field| field.focus_handle(cx).is_focused(window))
    }

    pub(super) fn composing(&self, cx: &App) -> bool {
        self.width.read(cx).is_composing() || self.height.read(cx).is_composing()
    }

    fn edited(&self, cx: &App) -> Option<Dimensions> {
        Dimensions::read(&self.width.read(cx).value(), &self.height.read(cx).value())
    }

    pub(super) fn revert(&mut self, window: &mut Window, cx: &mut Context<BrowserPane>) {
        for (field, edge) in [
            (&self.width, self.size.width),
            (&self.height, self.size.height),
        ] {
            field.update(cx, |f, cx| f.set_value(edge.to_string(), window, cx));
        }
        self.invalid = false;
    }

    pub(super) fn attach(&self, _view: &WebView) {
        self.zoom.set(None);
        #[cfg(target_os = "linux")]
        _view.companion_viewport(Some(self.size));
    }
}

impl BrowserPane {
    pub(super) fn viewport(&self) -> Option<&Viewport> {
        self.controls.as_ref()?.viewport.as_ref()
    }

    pub(super) fn toggle_viewport(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(c) = self.controls.as_mut() else {
            return;
        };
        c.zoom_popover = None;
        c.show_downloads = false;
        c.dismiss_suggestions();
        if c.viewport.take().is_some() {
            #[cfg(target_os = "linux")]
            if let Some(session) = &self.session {
                session.view.companion_viewport(None);
            }
            self.perform(Action::Zoom(self.page.zoom_factor()));
        } else if let Some(session) = &self.session {
            let viewport = Viewport::new(window, cx);
            viewport.attach(&session.view);
            c.viewport = Some(viewport);
        }
        self.focus_page(window, cx);
    }

    pub(super) fn apply_dimensions(
        &mut self,
        rotate: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(viewport) = self.controls.as_mut().and_then(|c| c.viewport.as_mut()) else {
            return;
        };
        let Some(size) = viewport.edited(cx) else {
            viewport.invalid = true;
            cx.notify();
            return;
        };
        self.resize_viewport(if rotate { size.rotated() } else { size }, window, cx)
    }

    fn resize_viewport(&mut self, size: Dimensions, window: &mut Window, cx: &mut Context<Self>) {
        let Some(viewport) = self.controls.as_mut().and_then(|c| c.viewport.as_mut()) else {
            return;
        };
        viewport.size = size;
        viewport.revert(window, cx);
        #[cfg(target_os = "linux")]
        if let Some(session) = &self.session {
            session.view.companion_viewport(Some(size));
        }
        self.focus_page(window, cx);
        cx.notify();
    }
}
