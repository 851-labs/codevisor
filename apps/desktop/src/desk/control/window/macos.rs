use super::{Frame, WindowContext};
use gpui::Window;
use objc2::{MainThreadMarker, rc::Retained};
use objc2_app_kit::{NSScreen, NSView, NSWindow};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};

fn native(window: &Window) -> Option<Retained<NSWindow>> {
    MainThreadMarker::new()?;
    let handle = HasWindowHandle::window_handle(window).ok()?;
    let RawWindowHandle::AppKit(appkit) = handle.as_raw() else {
        return None;
    };
    let view = unsafe { appkit.ns_view.cast::<NSView>().as_ref() };
    view.window()
}

pub(super) fn context(window: &Window, sidebar_visible: bool) -> Option<WindowContext> {
    let native = native(window)?;
    let frame = native.frame();
    Some(WindowContext {
        x: frame.origin.x,
        y: frame.origin.y,
        width: frame.size.width,
        height: frame.size.height,
        is_fullscreen: window.is_fullscreen(),
        is_minimized: native.isMiniaturized(),
        sidebar_visible,
    })
}

pub(super) fn restore(window: &Window) -> Result<(), &'static str> {
    let native = native(window).ok_or("Window is unavailable")?;
    if native.isMiniaturized() {
        native.deminiaturize(None);
    }
    Ok(())
}

pub(super) fn set_frame(window: &Window, frame: Frame) -> Result<(), &'static str> {
    let mtm = MainThreadMarker::new().ok_or("Window is unavailable")?;
    let native = native(window).ok_or("Window is unavailable")?;
    let content =
        native.frameRectForContentRect(NSRect::new(NSPoint::new(0., 0.), native.contentMinSize()));
    let minimum = native.minSize();
    let screens = NSScreen::screens(mtm);
    let displays = screens.iter().map(|screen| {
        let bounds = screen.visibleFrame();
        Frame {
            x: bounds.origin.x,
            y: bounds.origin.y,
            width: bounds.size.width,
            height: bounds.size.height,
        }
    });
    let frame = frame.validate(
        (
            minimum.width.max(content.size.width),
            minimum.height.max(content.size.height),
        ),
        displays,
    )?;
    native.setFrame_display(
        NSRect::new(
            NSPoint::new(frame.x, frame.y),
            NSSize::new(frame.width, frame.height),
        ),
        true,
    );
    Ok(())
}
