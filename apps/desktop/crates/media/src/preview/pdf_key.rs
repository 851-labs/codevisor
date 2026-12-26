use gpui::Keystroke;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u8)]
pub(super) enum PdfKey {
    First = b'F',
    Last = b'L',
    Next = b'N',
    Previous = b'P',
    Up = b'U',
    Down = b'D',
    ZoomIn = b'+',
    ZoomOut = b'-',
    Fit = b'0',
}

impl PdfKey {
    pub fn from_key(key: &Keystroke, mac: bool) -> Option<Self> {
        let m = key.modifiers;
        if m.alt || (if mac { m.control } else { m.platform }) {
            return None;
        }
        if m.control || m.platform {
            return match key.key.as_str() {
                "=" | "+" => Some(Self::ZoomIn),
                "-" if !m.shift => Some(Self::ZoomOut),
                "0" if !m.shift => Some(Self::Fit),
                _ => None,
            };
        }
        if m.shift {
            return None;
        }
        match key.key.as_str() {
            "pageup" => Some(Self::Previous),
            "pagedown" => Some(Self::Next),
            "home" => Some(Self::First),
            "end" => Some(Self::Last),
            "up" => Some(Self::Up),
            "down" => Some(Self::Down),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pdf_navigation_accepts_function_keys_but_leaves_selection_and_app_shortcuts_alone() {
        let key = |k: &'static str, mac| PdfKey::from_key(&Keystroke::parse(k).unwrap(), mac);
        for mac in [false, true] {
            assert_eq!(key("pagedown", mac), Some(PdfKey::Next));
            let mut page_up = Keystroke::parse("pageup").unwrap();
            page_up.modifiers.function = true;
            assert_eq!(PdfKey::from_key(&page_up, mac), Some(PdfKey::Previous));
            for k in [
                "alt-down",
                "shift-home",
                "cmd-end",
                "ctrl-pageup",
                "left",
                "right",
                "escape",
                "0",
            ] {
                assert_eq!(key(k, mac), None, "{k}");
            }
            let (zoom, fit) = if mac {
                ("cmd-=", "cmd-0")
            } else {
                ("ctrl-=", "ctrl-0")
            };
            assert_eq!(key(zoom, mac), Some(PdfKey::ZoomIn));
            assert_eq!(key(fit, mac), Some(PdfKey::Fit));
        }
        assert_eq!(key("ctrl-0", true), None);
        assert_eq!(key("cmd-0", false), None);
    }
}
