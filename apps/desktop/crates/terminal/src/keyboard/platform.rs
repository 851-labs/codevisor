use std::borrow::Cow;

use alacritty_terminal::term::TermMode;
use gpui::{App, Keystroke, Modifiers};

use super::encode::{character, printable_text};
use crate::settings::{OptionSide, Settings};

#[derive(Clone, Copy)]
pub(super) enum Platform {
    Mac { option_as_alt: bool },
    Other,
}

impl Platform {
    pub(super) fn current(settings: &Settings, modifiers: Modifiers, cx: &App) -> Self {
        if !cfg!(target_os = "macos") {
            return Self::Other;
        }
        let option_as_alt =
            modifiers.alt && settings.option_as_alt(cx.keyboard_layout().id(), || option_side(cx));
        Self::Mac { option_as_alt }
    }

    pub(super) fn translate(self, key: &Keystroke, mode: TermMode) -> Option<Cow<'_, Keystroke>> {
        let m = key.modifiers;
        if !m.alt || m.control || character(&key.key).is_none() {
            return Some(Cow::Borrowed(key));
        }
        match self {
            Self::Mac { .. } if m.function => None,
            Self::Mac {
                option_as_alt: false,
            } => {
                let report = mode.contains(TermMode::REPORT_ALL_KEYS_AS_ESC)
                    && printable_text(key).is_some();
                report.then_some(Cow::Borrowed(key))
            }
            Self::Other if !mode.intersects(TermMode::KITTY_KEYBOARD_PROTOCOL) => {
                Some(Cow::Borrowed(key))
            }
            _ if key.key_char.is_none() => Some(Cow::Borrowed(key)),
            _ => Some(Cow::Owned(Keystroke {
                key: key.key.clone(),
                modifiers: m,
                key_char: None,
            })),
        }
    }
}

pub(super) fn option_side(cx: &App) -> Option<OptionSide> {
    if cfg!(test) || cx.is_test() {
        return None;
    }
    #[cfg(target_os = "macos")]
    {
        macos::option_side()
    }
    #[cfg(not(target_os = "macos"))]
    None
}

#[cfg(target_os = "macos")]
mod macos {
    use crate::settings::OptionSide;

    const COMBINED_SESSION: i32 = 0;
    const LEFT_OPTION: u16 = 0x3a;
    const RIGHT_OPTION: u16 = 0x3d;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGEventSourceKeyState(state: i32, key: u16) -> bool;
    }

    pub(super) fn option_side() -> Option<OptionSide> {
        if unsafe { CGEventSourceKeyState(COMBINED_SESSION, RIGHT_OPTION) } {
            Some(OptionSide::Right)
        } else if unsafe { CGEventSourceKeyState(COMBINED_SESSION, LEFT_OPTION) } {
            Some(OptionSide::Left)
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{engine::Command, keyboard::Keyboard};
    use gpui::KeyDownEvent;

    fn key_down(stroke: &'static str) -> KeyDownEvent {
        KeyDownEvent {
            keystroke: Keystroke::parse(stroke).unwrap(),
            is_held: false,
            prefer_character_input: false,
        }
    }

    #[test]
    fn mac_option_can_send_meta_without_stealing_ime_or_workspace_keys() {
        let mut keyboard = Keyboard::default();
        let mut event = key_down("alt-s->ß");
        let legacy = TermMode::NONE;
        let mac = Platform::Mac {
            option_as_alt: true,
        };
        let kitty = TermMode::KITTY_KEYBOARD_PROTOCOL;
        assert!(matches!(
            keyboard.route(&event, legacy, mac, false),
            Some(Command::Input(text)) if text == "\x1bs"
        ));
        assert!(matches!(
            keyboard.route(&event, kitty, mac, false),
            Some(Command::Input(text)) if text == "\x1b[115;3u"
        ));
        assert_eq!(
            keyboard.release(&event.keystroke, kitty).as_deref(),
            Some("\x1b[115;3:3u")
        );
        event.prefer_character_input = true;
        assert!(keyboard.route(&event, kitty, mac, false).is_none());
        assert!(keyboard.release(&event.keystroke, kitty).is_none());
        for stroke in ["e", "cmd-alt-left", "fn-alt-s"] {
            let event = key_down(stroke);
            assert!(keyboard.route(&event, kitty, mac, false).is_none());
            assert!(keyboard.release(&event.keystroke, kitty).is_none());
        }
        assert!(matches!(
            keyboard.route(&key_down("alt-left"), kitty, mac, false),
            Some(Command::Input(text)) if text == "\x1bb"
        ));
    }

    #[test]
    fn only_the_configured_option_key_sends_meta_and_the_other_keeps_native_text() {
        use OptionSide::{Left, Right};

        let event = key_down("alt-s->ß");
        for (value, active, inactive) in [("left", Left, Right), ("right", Right, Left)] {
            let config = Settings::parse(&format!(
                "macos-option-as-alt={value}\nmacos-option-as-alt=invalid"
            ));
            let mut keyboard = Keyboard::default();
            let meta = Platform::Mac {
                option_as_alt: config.option_as_alt("com.apple.keylayout.German", || Some(active)),
            };
            assert!(matches!(
                keyboard.route(&event, TermMode::NONE, meta, false),
                Some(Command::Input(text)) if text == "\x1bs"
            ));
            for side in [Some(inactive), None] {
                let native = Platform::Mac {
                    option_as_alt: config.option_as_alt("com.apple.keylayout.US", || side),
                };
                for mode in [TermMode::NONE, TermMode::DISAMBIGUATE_ESC_CODES] {
                    assert!(keyboard.route(&event, mode, native, false).is_none());
                }
                let kitty = TermMode::KITTY_KEYBOARD_PROTOCOL;
                assert!(matches!(
                    keyboard.route(&event, kitty, native, false),
                    Some(Command::Input(text)) if text == "\x1b[115;3;223u"
                ));
                assert_eq!(
                    keyboard.release(&event.keystroke, kitty).as_deref(),
                    Some("\x1b[115;3:3u")
                );
            }
        }
    }

    #[test]
    fn native_option_preserves_matching_characters_and_dead_keys() {
        let mut keyboard = Keyboard::default();
        let mut event = key_down("alt-a->a");
        let native = Platform::Mac {
            option_as_alt: false,
        };
        let mode = TermMode::DISAMBIGUATE_ESC_CODES | TermMode::REPORT_EVENT_TYPES;
        assert!(keyboard.route(&event, mode, native, false).is_none());
        assert!(keyboard.release(&event.keystroke, mode).is_none());
        assert!(matches!(
            keyboard.route(&event, mode, Platform::Other, false),
            Some(Command::Input(text)) if text == "\x1b[97;3u"
        ));
        assert_eq!(
            keyboard.release(&event.keystroke, mode).as_deref(),
            Some("\x1b[97;3:3u")
        );
        event.keystroke.key_char = None;
        let all = TermMode::KITTY_KEYBOARD_PROTOCOL;
        assert!(keyboard.route(&event, all, native, false).is_none());
        assert!(keyboard.release(&event.keystroke, all).is_none());
    }

    #[test]
    fn altgr_text_is_left_to_the_input_handler_and_ordinary_alt_reaches_the_shell() {
        let mut keyboard = Keyboard::default();
        let mut event = key_down("ctrl-alt-q->@");
        event.prefer_character_input = true;
        let mode = TermMode::KITTY_KEYBOARD_PROTOCOL;
        assert!(
            keyboard
                .route(&event, mode, Platform::Other, false)
                .is_none()
        );
        assert!(keyboard.release(&event.keystroke, mode).is_none());
        let mut alt = key_down("alt-q");
        for text in [None, Some(""), Some("q")] {
            alt.keystroke.key_char = text.map(str::to_owned);
            assert!(matches!(
                keyboard.route(&alt, TermMode::NONE, Platform::Other, false),
                Some(Command::Input(text)) if text == "\x1bq"
            ));
        }
    }

    #[test]
    fn shifted_meta_reports_the_shifted_base_without_associated_option_text() {
        let mut keyboard = Keyboard::default();
        let event = key_down("alt-shift-s->Í");
        let mac = Platform::Mac {
            option_as_alt: true,
        };
        assert!(matches!(
            keyboard.route(&event, TermMode::NONE, mac, false),
            Some(Command::Input(text)) if text == "\x1bS"
        ));
        let mode = TermMode::KITTY_KEYBOARD_PROTOCOL;
        for platform in [mac, Platform::Other] {
            assert!(matches!(
                keyboard.route(&event, mode, platform, false),
                Some(Command::Input(text)) if text == "\x1b[115:83;4u"
            ));
            assert_eq!(
                keyboard.release(&event.keystroke, mode).as_deref(),
                Some("\x1b[115:83;4:3u")
            );
        }
    }
}
