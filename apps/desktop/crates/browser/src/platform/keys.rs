use crate::commands::Command;
use gpui::{Keystroke, Modifiers};

#[derive(Clone, PartialEq, Eq)]
pub(crate) enum Shortcut {
    Browser(Command),
    Desktop(Keystroke),
}

/// Limit native webviews to the same non-text shortcuts as the desktop.
/// A page keeps editing, IME, clipboard and all unmodified keystrokes.
pub(crate) fn shortcut(
    key: &str,
    control: bool,
    alt: bool,
    shift: bool,
    plugin: bool,
) -> Option<Shortcut> {
    use Command::*;
    let command = match (control, alt, shift, key) {
        (false, true, false, "left") => Some(Back),
        (false, true, false, "right") => Some(Forward),
        (true, false, false, "l") => Some(Location),
        (true, false, false, "f") => Some(Find),
        (true, false, false, "g") => Some(Next),
        (true, false, true, "g") => Some(Previous),
        (true, false, false, "r") => Some(Reload),
        (true, false, true, "r") => Some(HardReload),
        (true, false, _, "=" | "+") => Some(ZoomIn),
        (true, false, false, "-") => Some(ZoomOut),
        (true, false, false, "0") => Some(ZoomReset),
        _ => None,
    };
    if let Some(command) = command {
        return (!plugin).then_some(Shortcut::Browser(command));
    }
    if !control {
        return None;
    }
    match (alt, shift, key) {
        (
            false,
            false,
            "n" | "k" | "," | "w" | "b" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9",
        )
        | (false, _, "t" | "d" | "[" | "]")
        | (false, true, "a")
        | (true, false, "b" | "[" | "]" | "up" | "down" | "left" | "right") => {}
        _ => return None,
    }
    Some(Shortcut::Desktop(Keystroke {
        key: key.into(),
        key_char: None,
        modifiers: Modifiers {
            control,
            alt,
            shift,
            ..Default::default()
        },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_content_keeps_text_editing_keys() {
        for key in [
            "v", "c", "a", "x", "z", "y", "s", "space", "enter", "left", "tab",
        ] {
            assert!(shortcut(key, true, false, false, false).is_none());
        }
        assert!(shortcut("n", false, false, false, false).is_none());
        assert!(shortcut("w", true, true, false, false).is_none());
        assert!(shortcut("l", true, false, false, true).is_none());
    }

    #[test]
    fn browser_and_host_commands_are_routed_separately() {
        assert!(matches!(
            shortcut("left", false, true, false, false),
            Some(Shortcut::Browser(Command::Back))
        ));
        assert!(matches!(
            shortcut("g", true, false, true, false),
            Some(Shortcut::Browser(Command::Previous))
        ));
        for (key, alt, shift) in [
            ("t", false, false),
            ("w", false, false),
            ("]", false, true),
            ("up", true, false),
            ("9", false, false),
        ] {
            for plugin in [true, false] {
                let Some(Shortcut::Desktop(stroke)) = shortcut(key, true, alt, shift, plugin)
                else {
                    panic!("missing {key}");
                };
                assert_eq!(stroke.key, key);
                assert_eq!(stroke.key_char, None);
                assert_eq!(stroke.modifiers.alt, alt);
                assert_eq!(stroke.modifiers.shift, shift);
            }
        }
    }
}
