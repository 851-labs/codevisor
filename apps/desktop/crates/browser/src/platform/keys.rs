use crate::commands::Command;
use gpui::{Keystroke, Modifiers};

#[derive(Clone, PartialEq, Eq)]
pub(crate) enum Shortcut {
    Browser(Command),
    Desktop(Keystroke),
}

pub(crate) fn shortcut(
    key: &str,
    control: bool,
    alt: bool,
    shift: bool,
    plugin: bool,
) -> Option<Shortcut> {
    use Command::*;
    let command = match (control, alt, shift, key) {
        (false, false, false, "f3") => Some(Next),
        (false, false, true, "f3") => Some(Previous),
        (false, false, false, "f5") => Some(Reload),
        (true, false, false, "f5") | (false, false, true, "f5") => Some(HardReload),
        (false, false, false, "f12") | (true, false, true, "i") => Some(DeveloperTools),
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
    match (control, alt, shift, key) {
        (false, false, false, "f11")
        | (
            true,
            false,
            false,
            "n" | "k" | "," | "w" | "b" | "q" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9",
        )
        | (true, false, _, "t" | "d" | "[" | "]")
        | (true, false, true, "a" | "w" | "p")
        | (true, true, false, "b" | "[" | "]" | "up" | "down" | "left" | "right") => {}
        #[cfg(target_os = "linux")]
        (true, true, false, "pageup" | "pagedown") | (true, false, true, "pageup" | "pagedown") => {
        }
        _ => return None,
    }
    Some(desktop(key, control, alt, shift))
}

pub(crate) fn preview_shortcut(
    key: &str,
    control: bool,
    alt: bool,
    shift: bool,
) -> Option<Shortcut> {
    match (control, alt, shift, key) {
        (false, false, false, "escape")
        | (true, false, false, "s" | "f" | "g")
        | (true, false, true, "m" | "g") => Some(desktop(key, control, alt, shift)),
        _ => shortcut(key, control, alt, shift, true),
    }
}

fn desktop(key: &str, control: bool, alt: bool, shift: bool) -> Shortcut {
    Shortcut::Desktop(Keystroke {
        key: key.into(),
        key_char: None,
        modifiers: Modifiers {
            control,
            alt,
            shift,
            ..Default::default()
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previews_yield_to_file_and_shell_controls_but_leave_copy_to_the_page() {
        for (key, ctrl, shift) in [
            ("m", true, true),
            ("f", true, false),
            ("escape", false, false),
            ("w", true, false),
        ] {
            assert!(matches!(
                preview_shortcut(key, ctrl, false, shift),
                Some(Shortcut::Desktop(_))
            ));
        }
        for key in ["r", "l", "c"] {
            assert!(preview_shortcut(key, true, false, false).is_none());
        }
        assert!(preview_shortcut("f12", false, false, false).is_none());
    }

    #[test]
    fn web_content_keeps_text_editing_keys() {
        for key in [
            "v", "c", "a", "x", "z", "y", "s", "space", "enter", "left", "tab",
        ] {
            assert!(shortcut(key, true, false, false, false).is_none());
        }
        assert!(shortcut("n", false, false, false, false).is_none());
        assert!(shortcut("p", true, false, false, false).is_none());
        assert!(
            matches!(shortcut("f11",false,false,false,false),Some(Shortcut::Desktop(stroke)) if stroke.modifiers==Modifiers::none() && stroke.key=="f11")
        );
        assert!(shortcut("w", true, true, false, false).is_none());
        assert!(shortcut("t", true, true, true, false).is_none());
        assert!(shortcut("t", false, false, true, false).is_none());
        assert!(shortcut("l", true, false, false, true).is_none());
    }

    #[test]
    fn browser_function_keys_and_zoom_work_only_on_regular_pages() {
        use Command::*;
        for (key, control, shift, command) in [
            ("f3", false, false, Next),
            ("f3", false, true, Previous),
            ("f5", false, false, Reload),
            ("f5", true, false, HardReload),
            ("f5", false, true, HardReload),
            ("i", true, true, DeveloperTools),
            ("f12", false, false, DeveloperTools),
            ("=", true, false, ZoomIn),
            ("=", true, true, ZoomIn),
            ("+", true, true, ZoomIn),
            ("-", true, false, ZoomOut),
            ("0", true, false, ZoomReset),
        ] {
            assert!(
                shortcut(key, control, false, shift, false) == Some(Shortcut::Browser(command)),
                "{key}"
            );
            assert!(shortcut(key, control, false, shift, true).is_none());
        }
        assert!(shortcut("f5", true, true, false, false).is_none());
        assert!(shortcut("f3", true, false, false, false).is_none());
        assert!(shortcut("0", true, false, true, false).is_none());
        assert!(shortcut("+", true, true, false, false).is_none());
    }

    #[test]
    fn browser_and_host_commands_are_routed_separately() {
        assert!(matches!(
            shortcut("left", false, true, false, false),
            Some(Shortcut::Browser(Command::Back))
        ));
        assert!(matches!(
            shortcut("right", false, true, false, false),
            Some(Shortcut::Browser(Command::Forward))
        ));
        assert!(matches!(
            shortcut("g", true, false, true, false),
            Some(Shortcut::Browser(Command::Previous))
        ));
        for (key, alt, shift) in [
            ("t", false, false),
            ("t", false, true),
            ("w", false, false),
            ("q", false, false),
            ("w", false, true),
            ("p", false, true),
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
                assert_eq!(
                    stroke.modifiers,
                    Modifiers {
                        control: true,
                        alt,
                        shift,
                        ..Default::default()
                    }
                );
            }
        }
    }
}
