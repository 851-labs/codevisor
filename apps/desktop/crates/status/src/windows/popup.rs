use crate::{menu::MENU, taskbar::ICON_ID};
use std::ptr::null;
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT},
    UI::{
        Shell::{NOTIFYICONIDENTIFIER, Shell_NotifyIconGetRect},
        WindowsAndMessaging::*,
    },
};

pub(super) fn show(owner: HWND, mut point: POINT) -> i32 {
    let Some(menu) = Popup::new() else { return 0 };
    if point.x == -1 && point.y == -1 {
        point = keyboard_anchor(owner);
    }
    unsafe {
        SetForegroundWindow(owner);
        let id = TrackPopupMenu(
            menu.0,
            TPM_RETURNCMD | TPM_NONOTIFY | TPM_RIGHTBUTTON | TPM_BOTTOMALIGN,
            point.x,
            point.y,
            0,
            owner,
            null(),
        );
        PostMessageW(owner, WM_NULL, 0, 0);
        id
    }
}

fn keyboard_anchor(owner: HWND) -> POINT {
    let identifier = NOTIFYICONIDENTIFIER {
        cbSize: size_of::<NOTIFYICONIDENTIFIER>() as u32,
        hWnd: owner,
        uID: ICON_ID,
        ..Default::default()
    };
    let mut rect = RECT::default();
    if unsafe { Shell_NotifyIconGetRect(&identifier, &mut rect) } >= 0 {
        return POINT {
            x: rect.left,
            y: rect.top,
        };
    }
    let mut position = POINT::default();
    unsafe { GetCursorPos(&mut position) };
    position
}

struct Popup(HMENU);

impl Popup {
    fn new() -> Option<Self> {
        let handle = unsafe { CreatePopupMenu() };
        if handle.is_null() {
            return None;
        }
        let menu = Self(handle);
        for (id, action) in MENU {
            let added = if let Some(action) = action {
                let title = action.title().encode_utf16().chain([0]).collect::<Vec<_>>();
                unsafe { AppendMenuW(handle, MF_STRING, id as usize, title.as_ptr()) }
            } else {
                unsafe { AppendMenuW(handle, MF_SEPARATOR, 0, null()) }
            };
            if added == 0 {
                return None;
            }
        }
        Some(menu)
    }
}

impl Drop for Popup {
    fn drop(&mut self) {
        unsafe { DestroyMenu(self.0) };
    }
}
