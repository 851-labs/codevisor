use alacritty_terminal::{grid::Scroll, term::TermMode};
use gpui::{Context, KeyDownEvent, KeyUpEvent, Keystroke, Modifiers, Window};

use crate::{TerminalPane, engine::Command, screen::Local};

#[derive(Clone, Copy, PartialEq)]
enum Phase {
    Press,
    Repeat,
    Release,
}

impl TerminalPane {
    pub(super) fn key_down(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let key = &event.keystroke;
        if !self.ime.text.is_empty() || event.prefer_character_input {
            return;
        }
        let phase = if event.is_held {
            Phase::Repeat
        } else {
            Phase::Press
        };
        let m = key.modifiers;
        let shortcut = if cfg!(target_os = "macos") {
            m.platform && !m.control && !m.alt && !m.shift
        } else {
            m.control && m.shift && !m.alt && !m.platform
        };
        let name = key.key.as_str();
        match name {
            "c" if shortcut => self.command(Command::Local(Local::Copy)),
            "v" if shortcut => self.paste_clipboard(window, cx),
            "a" if shortcut => self.command(Command::Local(Local::SelectAll)),
            "k" if shortcut => self.clear(),
            "insert" if m.shift => self.paste_clipboard(window, cx),
            "insert" if m.control => self.command(Command::Local(Local::Copy)),
            "pageup" if m.shift => self.command(Command::Local(Local::Scroll(Scroll::PageUp))),
            "pagedown" if m.shift => self.command(Command::Local(Local::Scroll(Scroll::PageDown))),
            "home" if m.shift => self.command(Command::Local(Local::Scroll(Scroll::Top))),
            "end" if m.shift => self.command(Command::Local(Local::Scroll(Scroll::Bottom))),
            "up" if shortcut => self.command(Command::Local(Local::Scroll(Scroll::Top))),
            "down" if shortcut => self.command(Command::Local(Local::Scroll(Scroll::Bottom))),
            "left" if shortcut => self.input("\x01"),
            "right" if shortcut => self.input("\x05"),
            "backspace" if shortcut => self.input("\x15"),
            _ if m.platform => return,
            _ => {
                let Some(text) = encode(key, self.mode(), phase) else {
                    return;
                };
                self.input(text);
            }
        }
        cx.stop_propagation();
    }

    pub(super) fn key_up(&mut self, event: &KeyUpEvent, _: &mut Window, cx: &mut Context<Self>) {
        if !self.ime.text.is_empty() || event.keystroke.modifiers.platform {
            return;
        }
        if let Some(text) = encode(&event.keystroke, self.mode(), Phase::Release) {
            self.input(text);
            cx.stop_propagation();
        }
    }
}

fn encode(key: &Keystroke, mode: TermMode, phase: Phase) -> Option<String> {
    let m = key.modifiers;
    let name = key.key.as_str();
    let kitty = mode.intersects(TermMode::KITTY_KEYBOARD_PROTOCOL);
    let all = mode.contains(TermMode::REPORT_ALL_KEYS_AS_ESC);
    let events = mode.contains(TermMode::REPORT_EVENT_TYPES);
    if phase == Phase::Release && !events {
        return None;
    }
    let modifier = 1 + u8::from(m.shift) + 2 * u8::from(m.alt) + 4 * u8::from(m.control);
    let suffix = match (phase, events) {
        (Phase::Repeat, true) => ":2",
        (Phase::Release, true) => ":3",
        _ => "",
    };
    let parameter = format!("{modifier}{suffix}");
    let modified = modifier != 1 || !suffix.is_empty();
    if let Some(code) = function_key(name) {
        if let Some(number) = code.strip_suffix('~') {
            return Some(if modified {
                format!("\x1b[{number};{parameter}~")
            } else {
                format!("\x1b[{code}")
            });
        }
        if modified {
            if !kitty && cfg!(target_os = "macos") && modifier == 3 {
                match name {
                    "left" => return Some("\x1bb".into()),
                    "right" => return Some("\x1bf".into()),
                    _ => {}
                }
            }
            return Some(format!("\x1b[1;{parameter}{code}"));
        }
        let ss3 = if name.starts_with('f') {
            !kitty
        } else {
            mode.contains(TermMode::APP_CURSOR)
        };
        let prefix = if ss3 { 'O' } else { '[' };
        return Some(format!("\x1b{prefix}{code}"));
    }

    let special = match name {
        "escape" => Some(27),
        "enter" | "return" => Some(13),
        "tab" => Some(9),
        "backspace" => Some(127),
        _ => None,
    };
    let disambiguate = mode.contains(TermMode::DISAMBIGUATE_ESC_CODES);
    let encode_csi = all
        || (disambiguate
            && (name == "escape" || m.control || m.alt || (m.shift && special.is_some())));
    if encode_csi {
        let mut code = special.or_else(|| key_code(name))?.to_string();
        let typed = key
            .key_char
            .as_deref()
            .filter(|s| !s.is_empty() && !s.chars().any(char::is_control));
        if mode.contains(TermMode::REPORT_ALTERNATE_KEYS)
            && m.shift
            && let Some(c) = typed.and_then(|s| s.chars().next())
        {
            code.push_str(&format!(":{}", c as u32));
        }
        let associated = mode.contains(TermMode::REPORT_ASSOCIATED_TEXT)
            && phase != Phase::Release
            && !m.control;
        if associated && let Some(text) = typed {
            let points = text
                .chars()
                .map(|c| (c as u32).to_string())
                .collect::<Vec<_>>()
                .join(":");
            return Some(format!("\x1b[{code};{parameter};{points}u"));
        }
        return Some(if modified {
            format!("\x1b[{code};{parameter}u")
        } else {
            format!("\x1b[{code}u")
        });
    }
    if phase == Phase::Release {
        return None;
    }
    if m.shift && name == "tab" {
        return Some("\x1b[Z".into());
    }
    let text = if m.control && name == "backspace" {
        "\x08".into()
    } else if let Some(code) = special {
        char::from_u32(code)?.to_string()
    } else if m.control {
        control(name, m)?.to_string()
    } else if m.alt && !cfg!(target_os = "macos") {
        key.key_char.clone().unwrap_or_else(|| name.to_owned())
    } else {
        // Printable keys pass through the platform text input handler (including IME).
        return None;
    };
    Some(if m.alt { format!("\x1b{text}") } else { text })
}

fn key_code(name: &str) -> Option<u32> {
    if name == "space" {
        return Some(32);
    }
    let mut chars = name.chars();
    let code = chars.next()? as u32;
    chars.next().is_none().then_some(code)
}

fn control(name: &str, modifiers: Modifiers) -> Option<char> {
    let c = char::from_u32(key_code(name)?)?.to_ascii_lowercase();
    Some(match c {
        'a'..='z' => (c as u8 & 0x1f) as char,
        '@' | ' ' | '2' | '`' => '\0',
        '[' | '3' => '\x1b',
        '\\' | '4' => '\x1c',
        ']' | '5' => '\x1d',
        '^' | '6' => '\x1e',
        '/' if modifiers.shift => '\x7f',
        '_' | '-' | '/' | '7' => '\x1f',
        '8' | '?' => '\x7f',
        _ => return None,
    })
}

fn function_key(name: &str) -> Option<&'static str> {
    Some(match name {
        "up" => "A",
        "down" => "B",
        "right" => "C",
        "left" => "D",
        "home" => "H",
        "end" => "F",
        "insert" => "2~",
        "delete" => "3~",
        "pageup" => "5~",
        "pagedown" => "6~",
        "f1" => "P",
        "f2" => "Q",
        "f3" => "R",
        "f4" => "S",
        "f5" => "15~",
        "f6" => "17~",
        "f7" => "18~",
        "f8" => "19~",
        "f9" => "20~",
        "f10" => "21~",
        "f11" => "23~",
        "f12" => "24~",
        "f13" => "25~",
        "f14" => "26~",
        "f15" => "28~",
        "f16" => "29~",
        "f17" => "31~",
        "f18" => "32~",
        "f19" => "33~",
        "f20" => "34~",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shell_keys_distinguish_text_control_application_and_navigation_modes() {
        for (key, mode, sequence) in [
            ("a", TermMode::NONE, None),
            ("ctrl-c", TermMode::NONE, Some("\x03")),
            ("ctrl-space", TermMode::NONE, Some("\0")),
            ("ctrl-[", TermMode::NONE, Some("\x1b")),
            ("ctrl-/", TermMode::NONE, Some("\x1f")),
            ("enter", TermMode::NONE, Some("\r")),
            ("shift-tab", TermMode::NONE, Some("\x1b[Z")),
            ("backspace", TermMode::NONE, Some("\x7f")),
            ("up", TermMode::NONE, Some("\x1b[A")),
            ("up", TermMode::APP_CURSOR, Some("\x1bOA")),
            ("ctrl-right", TermMode::APP_CURSOR, Some("\x1b[1;5C")),
            ("ctrl-delete", TermMode::NONE, Some("\x1b[3;5~")),
            ("f1", TermMode::NONE, Some("\x1bOP")),
            ("shift-f12", TermMode::NONE, Some("\x1b[24;2~")),
        ] {
            let stroke = Keystroke::parse(key).unwrap();
            assert_eq!(
                encode(&stroke, mode, Phase::Press).as_deref(),
                sequence,
                "{key}"
            );
            assert_eq!(encode(&stroke, mode, Phase::Release), None);
        }
    }

    #[test]
    fn kitty_disambiguates_control_keys_and_reports_repeat_and_release() {
        let mode = TermMode::DISAMBIGUATE_ESC_CODES | TermMode::REPORT_EVENT_TYPES;
        let key = Keystroke::parse("ctrl-i").unwrap();
        assert_eq!(encode(&key, mode, Phase::Press).unwrap(), "\x1b[105;5u");
        assert_eq!(encode(&key, mode, Phase::Repeat).unwrap(), "\x1b[105;5:2u");
        assert_eq!(encode(&key, mode, Phase::Release).unwrap(), "\x1b[105;5:3u");
        let tab = Keystroke::parse("tab").unwrap();
        assert_eq!(encode(&tab, mode, Phase::Press).unwrap(), "\t");
    }
}
