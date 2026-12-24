use crate::VoiceCallCenter;
use gpui::{prelude::*, *};

impl VoiceCallCenter {
    pub(super) fn show_panel(&mut self, cx: &mut Context<Self>) {
        if self.panel.is_some() {
            return;
        }
        let Some(call) = self.call() else { return };
        let identity = call.mute.subscribe();
        let center = cx.entity();
        cx.defer(move |cx| {
            if identity.has_changed().is_err() || center.read(cx).panel.is_some() {
                return;
            }
            let options = panel_options(&center, cx);
            let owner = center.downgrade();
            let opening = identity.clone();
            let opened = cx.open_window(options, move |window, cx| {
                #[cfg(target_os = "macos")]
                configure_mac_panel(window);
                window.set_window_title("Voice call");
                center.update(cx, |this, cx| {
                    if opening.has_changed().is_err() || this.panel.is_some() {
                        window.remove_window();
                        return;
                    }
                    this.attach_panel(window, cx);
                });
                center.clone()
            });
            cx.spawn(async move |cx| {
                if let Err(error) = opened.await
                    && identity.has_changed().is_ok()
                {
                    let _ = owner.update(cx, |this, cx| this.finish(Some(error.to_string()), cx));
                }
            })
            .detach();
        });
    }

    fn attach_panel(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.panel = Some(window.window_handle());
        let mut previous = window.bounds().origin;
        cx.observe_window_bounds(window, move |this, window, cx| {
            let origin = window.bounds().origin;
            if this.panel == Some(window.window_handle()) && origin != previous {
                previous = origin;
                this.anchor_display = window.display(cx).map(|display| display.id());
                this.anchor = Some(origin);
                cx.emit(super::PanelPosition {
                    x: origin.x.into(),
                    y: origin.y.into(),
                });
            }
        })
        .detach();
        let weak = cx.weak_entity();
        window.on_window_should_close(cx, move |window, cx| {
            let _ = weak.update(cx, |this, cx| {
                if this.panel != Some(window.window_handle()) {
                    return;
                }
                this.panel = None;
                this.end(cx)
            });
            true
        });
    }
}

fn panel_options(center: &Entity<VoiceCallCenter>, cx: &mut App) -> WindowOptions {
    let (home, display) = cx
        .active_window()
        .and_then(|w| {
            w.update(cx, |_, window, cx| {
                (Some(window.bounds()), window.display(cx))
            })
            .ok()
        })
        .unwrap_or_default();
    let panel = center.read(cx);
    let display = panel
        .anchor_display
        .and_then(|id| cx.find_display(id))
        .or(display)
        .or_else(|| cx.primary_display());
    let bounds = display.as_ref().map(|screen| {
        let visible = screen.visible_bounds();
        placement(home.unwrap_or(visible), panel.anchor, visible)
    });
    WindowOptions {
        display_id: display.map(|screen| screen.id()),
        window_bounds: bounds.map(WindowBounds::Windowed),
        window_decorations: Some(WindowDecorations::Client),
        titlebar: None,
        focus: false,
        kind: if cfg!(any(target_os = "macos", target_os = "windows")) {
            WindowKind::PopUp
        } else {
            WindowKind::Floating
        },
        app_owns_titlebar_drag: true,
        is_resizable: false,
        is_minimizable: false,
        window_background: WindowBackgroundAppearance::Transparent,
        ..Default::default()
    }
}

#[cfg(target_os = "macos")]
fn configure_mac_panel(window: &Window) {
    use objc2_app_kit::{NSFloatingWindowLevel, NSView, NSWindowStyleMask};
    use raw_window_handle::{HasWindowHandle, RawWindowHandle};

    let Ok(handle) = HasWindowHandle::window_handle(window) else {
        return;
    };
    let RawWindowHandle::AppKit(handle) = handle.as_raw() else {
        return;
    };
    let view = unsafe { handle.ns_view.cast::<NSView>().as_ref() };
    if let Some(panel) = view.window() {
        panel.setStyleMask(NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel);
        panel.setLevel(NSFloatingWindowLevel);
        panel.setHasShadow(false);
        panel.setHidesOnDeactivate(false);
    }
}

fn placement(
    home: Bounds<Pixels>,
    anchor: Option<Point<Pixels>>,
    screen: Bounds<Pixels>,
) -> Bounds<Pixels> {
    let size = size(px(372.), px(101.));
    let origin = anchor.unwrap_or_else(|| {
        point(
            home.center().x - size.width / 2.,
            home.bottom() - size.height - px(40.),
        )
    });
    let x = origin.x.min(screen.right() - size.width).max(screen.left());
    let y = origin
        .y
        .min(screen.bottom() - size.height)
        .max(screen.top());
    Bounds::new(point(x, y), size)
}

#[cfg(test)]
mod tests {
    use super::{Bounds, placement, point, px, size};

    #[test]
    fn pill_is_centered_above_home_or_kept_inside_the_visible_display() {
        let screen = Bounds::new(point(px(0.), px(24.)), size(px(1000.), px(800.)));
        let home = Bounds::new(point(px(50.), px(50.)), size(px(700.), px(600.)));
        let placed = placement(home, None, screen);
        assert_eq!(placed.center().x, home.center().x);
        assert_eq!(placed.bottom() - px(24.), home.bottom() - px(64.));

        let restored = placement(home, Some(point(px(1200.), px(-300.))), screen);
        assert_eq!(restored.right(), screen.right());
        assert_eq!(restored.top(), screen.top());
    }
}
