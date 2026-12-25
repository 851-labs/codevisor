use std::fmt::Write;

use alacritty_terminal::term::TermMode;
use gpui::{Keystroke, Modifiers};

use super::Phase;

#[derive(Default)]
pub(super) struct Pressed(Vec<Keystroke>);

impl Pressed {
    fn remember(&mut self, key: &Keystroke) {
        if !self.0.iter().any(|held| held.key == key.key) {
            self.0.push(key.clone());
        }
    }

    pub(super) fn press(
        &mut self,
        key: &Keystroke,
        mode: TermMode,
        phase: Phase,
        caps: bool,
    ) -> Option<String> {
        let text = encode(key, mode, phase, caps);
        if mode.contains(TermMode::REPORT_EVENT_TYPES) && (text.is_some() || key.key_char.is_some())
        {
            self.remember(key);
        }
        text
    }

    pub(super) fn release(
        &mut self,
        key: &Keystroke,
        mode: TermMode,
        caps: bool,
    ) -> Option<String> {
        let index = self.0.iter().position(|held| held.key == key.key)?;
        let mut pressed = self.0.swap_remove(index);
        pressed.modifiers = key.modifiers;
        encode(&pressed, mode, Phase::Release, caps)
    }

    pub(super) fn merge(&mut self, other: Self) {
        for held in other.0 {
            self.remember(&held);
        }
    }

    pub(super) fn drain(&mut self) -> impl Iterator<Item = Keystroke> {
        self.0.drain(..)
    }
}

pub(super) fn encode(key: &Keystroke, mode: TermMode, phase: Phase, caps: bool) -> Option<String> {
    let kitty = mode.intersects(TermMode::KITTY_KEYBOARD_PROTOCOL);
    let events = mode.contains(TermMode::REPORT_EVENT_TYPES);
    if phase == Phase::Release && !events {
        return None;
    }

    let name = key.key.as_str();
    let modifiers = 1 + modifier_bits(key.modifiers, kitty && caps);
    let event = match (phase, events) {
        (Phase::Repeat, true) => ":2",
        (Phase::Release, true) => ":3",
        _ => "",
    };
    if let Some(code) = function_key(name, kitty) {
        let application = !kitty && (name.starts_with('f') || mode.contains(TermMode::APP_CURSOR));
        return Some(function_sequence(code, application, modifiers, event));
    }

    let special = match name {
        "escape" => Some(27),
        "enter" | "return" => Some(13),
        "tab" => Some(9),
        "backspace" => Some(127),
        _ => None,
    };
    if kitty {
        return kitty_sequence(key, mode, phase, special, modifiers, event);
    }
    legacy_sequence(key, special, modifiers)
}

pub(super) fn modifier_bits(mods: Modifiers, caps: bool) -> u8 {
    u8::from(mods.shift)
        | (u8::from(mods.alt) << 1)
        | (u8::from(mods.control) << 2)
        | (u8::from(mods.platform) << 3)
        | (u8::from(caps) << 6)
}

fn function_sequence(code: &str, application: bool, modifiers: u8, event: &str) -> String {
    if let Some(number) = code.strip_suffix('~') {
        return if modifiers == 1 && event.is_empty() {
            format!("\x1b[{code}")
        } else {
            format!("\x1b[{number};{modifiers}{event}~")
        };
    }
    if modifiers != 1 || !event.is_empty() {
        return format!("\x1b[1;{modifiers}{event}{code}");
    }
    let prefix = if application { 'O' } else { '[' };
    format!("\x1b{prefix}{code}")
}

fn kitty_sequence(
    key: &Keystroke,
    mode: TermMode,
    phase: Phase,
    special: Option<u32>,
    modifiers: u8,
    event: &str,
) -> Option<String> {
    let m = key.modifiers;
    let all = mode.contains(TermMode::REPORT_ALL_KEYS_AS_ESC);
    if !all && matches!(special, Some(9 | 13 | 127)) {
        if phase == Phase::Release {
            return None;
        }
        if !m.modified() {
            return Some(char::from_u32(special?)?.to_string());
        }
    }
    let name = key.key.as_str();
    let extended = match name {
        "menu" => Some(57363),
        "printscreen" => Some(57361),
        "pause" => Some(57362),
        "scrolllock" => Some(57359),
        "numlock" => Some(57360),
        _ => name
            .strip_prefix('f')
            .and_then(|number| number.parse::<u32>().ok())
            .filter(|number| (13..=35).contains(number))
            .map(|number| 57376 + number - 13),
    };
    let functional = special.or(extended);
    let text = printable_text(key);
    let produces_text = !m.control && (!m.alt || text.is_some());
    if !all && functional.is_none() && produces_text && phase != Phase::Release {
        return None;
    }

    let code = functional.or_else(|| character(name).map(u32::from))?;
    let mut sequence = format!("\x1b[{code}");
    if mode.contains(TermMode::REPORT_ALTERNATE_KEYS)
        && m.shift
        && functional.is_none()
        && let Some(shifted) = shifted_character(key, text)
        && shifted as u32 != code
    {
        let _ = write!(sequence, ":{}", shifted as u32);
    }
    let has_modifiers = modifiers != 1 || !event.is_empty();
    if has_modifiers {
        let _ = write!(sequence, ";{modifiers}{event}");
    }
    if mode.contains(TermMode::REPORT_ASSOCIATED_TEXT)
        && produces_text
        && phase != Phase::Release
        && functional.is_none()
        && let Some(text) = text
    {
        if !has_modifiers {
            sequence.push(';');
        }
        for (index, character) in text.chars().enumerate() {
            sequence.push(if index == 0 { ';' } else { ':' });
            let _ = write!(sequence, "{}", character as u32);
        }
    }
    sequence.push('u');
    Some(sequence)
}

fn shifted_character(key: &Keystroke, text: Option<&str>) -> Option<char> {
    if key.modifiers.alt || key.modifiers.control {
        return character(&key.key).map(|c| c.to_ascii_uppercase());
    }
    text?.chars().next()
}

fn legacy_sequence(key: &Keystroke, special: Option<u32>, modifiers: u8) -> Option<String> {
    let m = key.modifiers;
    let text = match special {
        Some(127) if m.control => "\x08".into(),
        Some(9) if modifiers == 2 => return Some("\x1b[Z".into()),
        Some(code) if code != 127 && !matches!(modifiers, 1 | 3) => {
            return Some(format!("\x1b[27;{modifiers};{code}~"));
        }
        Some(code) => char::from_u32(code)?.to_string(),
        None if m.control => {
            let c = character(&key.key)?;
            if let Some(control) = control(c, m.shift) {
                control.to_string()
            } else {
                return Some(format!("\x1b[{};{modifiers}u", c as u32));
            }
        }
        None if m.alt => {
            let c = character(&key.key)?;
            let base = if m.shift { c.to_ascii_uppercase() } else { c };
            printable_text(key).map_or_else(|| base.to_string(), str::to_owned)
        }
        None => return None,
    };
    Some(if m.alt { format!("\x1b{text}") } else { text })
}

pub(super) fn printable_text(key: &Keystroke) -> Option<&str> {
    key.key_char
        .as_deref()
        .filter(|s| !s.is_empty() && !s.chars().any(char::is_control))
}

pub(super) fn character(name: &str) -> Option<char> {
    if name == "space" {
        return Some(' ');
    }
    let mut chars = name.chars();
    let c = chars.next()?;
    (chars.next().is_none() && !c.is_control()).then_some(c)
}

fn control(c: char, shift: bool) -> Option<char> {
    Some(match c.to_ascii_lowercase() {
        'a'..='z' if !shift => (c as u8 & 0x1f) as char,
        '0' | '1' | '9' => c,
        '@' | ' ' | '2' | '`' => '\0',
        '[' | '3' => '\x1b',
        '\\' | '4' => '\x1c',
        ']' | '5' => '\x1d',
        '^' | '~' | '6' => '\x1e',
        '/' if shift => '\x7f',
        '_' | '-' | '/' | '7' => '\x1f',
        '8' | '?' => '\x7f',
        _ => return None,
    })
}

fn function_key(name: &str, kitty: bool) -> Option<&'static str> {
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
        "f3" if kitty => "13~",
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
        _ if kitty => return None,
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
