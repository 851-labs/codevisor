use gpui::{
    App, Bounds, Pixels, PlatformDisplay, Window, WindowBounds, WindowOptions, point, px, size,
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub(crate) struct Placement {
    display: Option<Uuid>,
    normal: Bounds<Pixels>,
    maximized: bool,
}

fn identifier(display: &dyn PlatformDisplay) -> Option<Uuid> {
    display.uuid().ok().filter(|id| !id.is_nil())
}

fn minimum() -> gpui::Size<Pixels> {
    size(px(480.), px(600.))
}

fn usable(frame: Bounds<Pixels>) -> bool {
    let Bounds { origin, size } = frame;
    size.width > px(0.)
        && size.height > px(0.)
        && [origin.x, origin.y, size.width, size.height]
            .into_iter()
            .all(|v| v.as_f32().is_finite())
}

pub(crate) fn options(saved: Option<Placement>, cx: &App) -> WindowOptions {
    let display = saved
        .and_then(|placement| placement.display)
        .and_then(|id| {
            cx.displays()
                .into_iter()
                .find(|screen| identifier(screen.as_ref()) == Some(id))
        })
        .or_else(|| cx.primary_display());
    let target = display.as_deref();
    let visible = target
        .map(PlatformDisplay::visible_bounds)
        .filter(|area| usable(*area))
        .unwrap_or_else(|| Bounds::new(point(px(0.), px(0.)), size(px(1280.), px(820.))));
    WindowOptions {
        window_bounds: Some(restore(saved, target.and_then(identifier), visible)),
        window_min_size: Some(minimum()),
        display_id: target.map(PlatformDisplay::id),
        ..Default::default()
    }
}

fn restore(
    saved: Option<Placement>,
    display: Option<Uuid>,
    visible: Bounds<Pixels>,
) -> WindowBounds {
    let saved = saved.filter(|frame| usable(frame.normal));
    let preferred = saved.map_or(size(px(1280.), px(820.)), |s| s.normal.size);
    let fitted = preferred.min(&visible.size).max(&minimum());
    let dx = (visible.size.width - fitted.width).max(px(0.));
    let dy = (visible.size.height - fitted.height).max(px(0.));
    let offset = match saved {
        Some(frame) if frame.display == display => point(
            frame.normal.origin.x.clamp(px(0.), dx),
            frame.normal.origin.y.clamp(px(0.), dy),
        ),
        _ => point((dx / 2.).floor(), (dy / 2.).floor()),
    };
    let bounds = Bounds::new(visible.origin + offset, fitted);
    if saved.is_some_and(|frame| frame.maximized) {
        WindowBounds::Maximized(bounds)
    } else {
        WindowBounds::Windowed(bounds)
    }
}

impl Placement {
    pub(crate) fn read(previous: Option<Self>, window: &Window, cx: &App) -> Option<Self> {
        if window.is_fullscreen() {
            return None;
        }
        let display = window.display(cx)?;
        #[cfg(target_os = "linux")]
        let bounds = desktop_status::window_bounds(window);
        #[cfg(not(target_os = "linux"))]
        let bounds = window.window_bounds();
        Self::capture(
            previous,
            identifier(display.as_ref()),
            display.visible_bounds(),
            bounds,
        )
    }

    fn capture(
        previous: Option<Self>,
        display: Option<Uuid>,
        visible: Bounds<Pixels>,
        frame: WindowBounds,
    ) -> Option<Self> {
        if !usable(visible) {
            return None;
        }
        let (bounds, maximized) = match frame {
            WindowBounds::Fullscreen(_) => return None,
            WindowBounds::Windowed(bounds) => (bounds, false),
            WindowBounds::Maximized(_) => (restore(previous, display, visible).get_bounds(), true),
        };
        if !usable(bounds) || !bounds.intersects(&visible) {
            return None;
        }
        Some(Self {
            display,
            normal: Bounds::new(bounds.origin - visible.origin, bounds.size),
            maximized,
        })
    }
}

#[cfg(test)]
mod tests;
