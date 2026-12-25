use super::Spec;
use gpui::{App, Window};
use image::RgbaImage;
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::ptr::{copy_nonoverlapping, null_mut};
use windows_sys::Win32::{
    Foundation::{HWND, POINT},
    Graphics::Gdi::{
        BI_RGB, BITMAPINFO, BITMAPINFOHEADER, CreateBitmap, CreateDIBSection, DIB_RGB_COLORS,
        DeleteObject, HBITMAP,
    },
    UI::WindowsAndMessaging::{
        CreateIconIndirect, DestroyIcon, GetCursor, GetCursorPos, GetForegroundWindow, HCURSOR,
        ICONINFO, IDC_ARROW, LoadCursorW, SetCursor, WindowFromPoint,
    },
};

struct Bitmap(HBITMAP);

impl Drop for Bitmap {
    fn drop(&mut self) {
        unsafe {
            DeleteObject(self.0);
        }
    }
}

impl Bitmap {
    fn color(mut pixels: RgbaImage) -> Option<Self> {
        for pixel in pixels.pixels_mut() {
            let alpha = u16::from(pixel[3]);
            pixel.0.swap(0, 2);
            for channel in &mut pixel.0[..3] {
                *channel = ((u16::from(*channel) * alpha + 127) / 255) as u8;
            }
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: pixels.width() as i32,
                biHeight: -(pixels.height() as i32),
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = null_mut();
        let handle = unsafe {
            CreateDIBSection(null_mut(), &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0)
        };
        if handle.is_null() {
            return None;
        }
        let bitmap = Self(handle);
        if bits.is_null() {
            return None;
        }
        let bytes = pixels.into_raw();
        unsafe {
            copy_nonoverlapping(bytes.as_ptr(), bits.cast(), bytes.len());
        }
        Some(bitmap)
    }

    fn mask(spec: Spec) -> Option<Self> {
        let bytes = vec![0u8; (spec.width.div_ceil(16) * 2 * spec.height) as usize];
        let mask = unsafe {
            CreateBitmap(
                spec.width as i32,
                spec.height as i32,
                1,
                1,
                bytes.as_ptr().cast(),
            )
        };
        if mask.is_null() {
            return None;
        }
        Some(Self(mask))
    }
}

pub(super) struct Cursor {
    window: HWND,
    handle: HCURSOR,
}

impl Cursor {
    pub(super) fn new(pixels: RgbaImage, spec: Spec, window: &Window, _: &mut App) -> Option<Self> {
        let RawWindowHandle::Win32(host) = HasWindowHandle::window_handle(window).ok()?.as_raw()
        else {
            return None;
        };
        let color = Bitmap::color(pixels)?;
        let mask = Bitmap::mask(spec)?;
        let handle = unsafe {
            CreateIconIndirect(&ICONINFO {
                fIcon: 0,
                xHotspot: spec.hotspot[0],
                yHotspot: spec.hotspot[1],
                hbmMask: mask.0,
                hbmColor: color.0,
            })
        };
        if handle.is_null() {
            return None;
        }
        Some(Self {
            window: host.hwnd.get() as HWND,
            handle,
        })
    }

    pub(super) fn show(&self) {
        let mut position = POINT::default();
        unsafe {
            if GetForegroundWindow() == self.window
                && GetCursorPos(&mut position) != 0
                && WindowFromPoint(position) == self.window
                && GetCursor() != self.handle
            {
                SetCursor(self.handle);
            }
        }
    }
}

impl Drop for Cursor {
    fn drop(&mut self) {
        unsafe {
            if GetCursor() == self.handle {
                SetCursor(LoadCursorW(null_mut(), IDC_ARROW));
            }
            DestroyIcon(self.handle);
        }
    }
}
