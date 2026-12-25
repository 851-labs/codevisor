use super::Viewport;
use crate::{Session, platform::Action};
use desktop_ui::{column, muted};
use gpui::{AnyElement, App, canvas, point, prelude::*, px, size};
use std::rc::Rc;

impl Viewport {
    pub(crate) fn frame(&self, mut native: AnyElement, session: &Session, cx: &App) -> AnyElement {
        #[cfg(target_os = "linux")]
        if session.view.is_companion() {
            return native;
        }
        let target = self.size;
        let zoom = self.zoom.clone();
        let view = Rc::downgrade(&session.view);
        let host = Rc::downgrade(&session.host);
        let mut warning = column()
            .size_full()
            .items_center()
            .justify_center()
            .p_3()
            .child(muted("Enlarge this pane or choose smaller dimensions.", cx))
            .into_any_element();
        canvas(
            move |bounds, window, cx| {
                let host = host.upgrade()?;
                if *host != window.window_handle() {
                    return None;
                }
                let view = view.upgrade()?;
                let width = f32::from(bounds.size.width);
                let height = f32::from(bounds.size.height);
                #[cfg(target_os = "macos")]
                let (units, density) = (1., 1.);
                #[cfg(target_os = "linux")]
                let (units, density) = (view.viewport_scale(window), 1.);
                #[cfg(target_os = "windows")]
                let (units, density) = (window.scale_factor(), window.scale_factor());
                let Some(fit) = target.fit(width * units, height * units, density) else {
                    warning.prepaint_as_root(bounds.origin, bounds.size.into(), window, cx);
                    return Some(warning);
                };
                if zoom.replace(Some(fit.zoom)) != Some(fit.zoom) {
                    view.perform(Action::Zoom(fit.zoom));
                }
                let w = f32::from(fit.width) / units;
                let h = f32::from(fit.height) / units;
                let offset = point(
                    px(((width - w) / 2.).floor()),
                    px(((height - h) / 2.).floor()),
                );
                native.prepaint_as_root(
                    bounds.origin + offset,
                    size(px(w), px(h)).into(),
                    window,
                    cx,
                );
                Some(native)
            },
            |_, element, window, cx| {
                if let Some(mut element) = element {
                    element.paint(window, cx);
                }
            },
        )
        .size_full()
        .into_any_element()
    }
}
