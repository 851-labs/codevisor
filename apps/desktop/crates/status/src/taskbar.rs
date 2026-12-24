use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, WPARAM},
    UI::{
        Shell::*,
        WindowsAndMessaging::{HICON, WM_APP, WM_CONTEXTMENU},
    },
};

const CALLBACK: u32 = WM_APP + 1;
pub(crate) const ICON_ID: u32 = 1;
const KEY_SELECT: u32 = NIN_SELECT | NINF_KEY;

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum Event {
    Open,
    Menu { x: i32, y: i32 },
}

pub(crate) fn data(window: HWND, icon: HICON) -> NOTIFYICONDATAW {
    let mut tip = [0; 128];
    for (unit, value) in tip.iter_mut().zip("Codevisor".encode_utf16()) {
        *unit = value;
    }
    NOTIFYICONDATAW {
        cbSize: size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: window,
        uID: ICON_ID,
        uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP | NIF_SHOWTIP,
        uCallbackMessage: CALLBACK,
        hIcon: icon,
        szTip: tip,
        Anonymous: NOTIFYICONDATAW_0 {
            uVersion: NOTIFYICON_VERSION_4,
        },
        ..Default::default()
    }
}

pub(crate) fn decode(message: u32, wparam: WPARAM, lparam: LPARAM) -> Option<Event> {
    if message != CALLBACK || (lparam as u32 >> 16) != ICON_ID {
        return None;
    }
    match lparam as u32 & 0xffff {
        NIN_SELECT | KEY_SELECT => Some(Event::Open),
        WM_CONTEXTMENU => Some(Event::Menu {
            x: wparam as i16 as i32,
            y: (wparam >> 16) as i16 as i32,
        }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ptr::null_mut;
    use windows_sys::Win32::UI::WindowsAndMessaging::WM_MOUSEMOVE;

    #[test]
    fn version_four_callbacks_scope_clicks_to_this_icon_and_keep_signed_screen_coordinates() {
        let icon = data(null_mut(), null_mut());
        let click = |position, code| {
            decode(
                icon.uCallbackMessage,
                position,
                ((icon.uID << 16) | code) as isize,
            )
        };
        assert_eq!(click(0, NIN_SELECT), Some(Event::Open));
        assert_eq!(click(0, NIN_SELECT | NINF_KEY), Some(Event::Open));
        assert_eq!(
            click(0x0032_ff88, WM_CONTEXTMENU),
            Some(Event::Menu { x: -120, y: 50 })
        );
        assert_eq!(
            click(0xffff_ffff, WM_CONTEXTMENU),
            Some(Event::Menu { x: -1, y: -1 })
        );
        assert_eq!(click(0, WM_MOUSEMOVE), None);
        assert_eq!(decode(icon.uCallbackMessage, 0, NIN_SELECT as isize), None);
        assert_eq!(decode(WM_MOUSEMOVE, 0, 0x0001_0400), None);
    }
}
