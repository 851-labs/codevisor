use anyhow::{Context, Result, bail};
use gpui::{Pixels, Point, Window, WindowBounds, point, px};
use raw_window_handle::{HasDisplayHandle, HasWindowHandle, RawDisplayHandle, RawWindowHandle};
use x11rb::{
    connection::Connection,
    protocol::xproto::{AtomEnum, ConfigureWindowAux, ConnectionExt},
    xcb_ffi::XCBConnection,
};

pub fn restore_after_map(window: &Window, bounds: WindowBounds) {
    window.on_next_frame(move |window, _| {
        if !window.is_maximized() && !window.is_fullscreen() {
            let _ = restore_position(window, bounds.get_bounds().origin);
            if matches!(bounds, WindowBounds::Maximized(_)) {
                window.zoom_window();
            }
        }
    });
}

pub fn window_bounds(window: &Window) -> WindowBounds {
    let frame = window.window_bounds();
    let WindowBounds::Windowed(mut normal) = frame else {
        return frame;
    };
    let position = with_x11(window, |xcb, xid, screen| {
        let root = xcb
            .setup()
            .roots
            .get(screen)
            .context("Missing X11 screen")?
            .root;
        let translated = xcb.translate_coordinates(xid, root, 0, 0)?.reply()?;
        anyhow::ensure!(translated.same_screen, "The X11 window changed screen");
        let pixel = |coord: i16| px(f32::from(coord) / window.scale_factor());
        Ok(point(pixel(translated.dst_x), pixel(translated.dst_y)))
    });
    if let Ok(Some(origin)) = position {
        normal.origin = origin;
    }
    WindowBounds::Windowed(normal)
}

fn with_x11<T>(
    window: &Window,
    action: impl FnOnce(&XCBConnection, u32, usize) -> Result<T>,
) -> Result<Option<T>> {
    let handle = HasWindowHandle::window_handle(window)?;
    let display = window.display_handle()?;
    match (handle.as_raw(), display.as_raw()) {
        (RawWindowHandle::Xcb(xid), RawDisplayHandle::Xcb(display)) => {
            let connection = display
                .connection
                .context("Missing X11 display connection")?;
            let xcb =
                unsafe { XCBConnection::from_raw_xcb_connection(connection.as_ptr(), false)? };
            let result = action(&xcb, xid.window.get(), display.screen.try_into()?)?;
            xcb.flush()?;
            Ok(Some(result))
        }
        (RawWindowHandle::Wayland(_), RawDisplayHandle::Wayland(_)) => Ok(None),
        _ => bail!("Unsupported Linux window handle"),
    }
}

pub(super) fn set_mapped(window: &Window, show: bool) -> Result<()> {
    let mapped = with_x11(window, |xcb, xid, _| {
        if show {
            xcb.map_window(xid)?;
        } else {
            xcb.unmap_window(xid)?;
        }
        Ok(())
    })?;
    if mapped.is_none() && !show {
        window.minimize_window();
    }
    Ok(())
}

fn frame_origin(origin: Point<Pixels>, scale: f32, extents: &[u32]) -> (i32, i32) {
    let (left, top) = match extents {
        &[left, _, top, _] if left <= u16::MAX as u32 && top <= u16::MAX as u32 => {
            (left as i32, top as i32)
        }
        _ => (0, 0),
    };
    let offset = |value: Pixels, border: i32| {
        ((value.as_f32() * scale).round() as i32)
            .saturating_sub(border)
            .max(0)
    };
    (offset(origin.x, left), offset(origin.y, top))
}

fn restore_position(window: &Window, origin: Point<Pixels>) -> Result<()> {
    with_x11(window, |xcb, xid, _| {
        let property = xcb.intern_atom(true, b"_NET_FRAME_EXTENTS")?.reply()?.atom;
        let extents = if property == x11rb::NONE {
            Vec::new()
        } else {
            let reply = xcb
                .get_property(false, xid, property, AtomEnum::CARDINAL, 0, 4)?
                .reply()?;
            reply.value32().into_iter().flatten().collect()
        };
        let (x, y) = frame_origin(origin, window.scale_factor(), &extents);
        xcb.configure_window(xid, &ConfigureWindowAux::new().x(x).y(y))?;
        Ok(())
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::frame_origin;
    use gpui::{point, px};

    #[test]
    fn restoration_accounts_for_the_current_window_managers_decorations() {
        let origin = point(px(154.), px(131.));
        assert_eq!(frame_origin(origin, 1., &[1, 1, 20, 5]), (153, 111));
        assert_eq!(frame_origin(origin, 2., &[1, 1, 20, 5]), (307, 242));
        assert_eq!(frame_origin(origin, 1., &[]), (154, 131));
        assert_eq!(frame_origin(origin, 1., &[3, 3, u32::MAX, 3]), (154, 131));
        assert_eq!(
            frame_origin(point(px(0.), px(0.)), 1., &[1, 1, 20, 5]),
            (0, 0)
        );
    }
}
