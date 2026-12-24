mod control;
mod ime;
pub(crate) use ime::Composition;
mod keyboard;
mod routing;
mod scroll;
pub(crate) use control::Control;
pub(crate) use keyboard::Keyboard;
pub(crate) use scroll::{Scroll, crown};

use gpui::{Keystroke, Modifiers};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq)]
pub struct Pointer {
    pub x: f32,
    pub y: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Key {
    pub mac: u16,
    pub hid: u16,
    pub sym: u32,
}
#[derive(Clone, Debug, PartialEq)]
pub enum Input {
    Move(Pointer, u8),
    Button(Pointer, u8, bool, u8, u8),
    Scroll(Pointer, i32, i32, u8),
    Key(Key, bool, bool, u8),
    Text(String),
}

impl Input {
    pub fn transient(&self) -> bool {
        matches!(
            self,
            Self::Move(..) | Self::Scroll(..) | Self::Key(_, true, true, _)
        )
    }

    pub fn native(self) -> Value {
        match self {
            Self::Move(p, m) => json!({"move":{"_0":p,"modifiers":m}}),
            Self::Button(p, b, d, n, m) => {
                json!({"button":{"_0":p,"button":b,"down":d,"clicks":n,"modifiers":m}})
            }
            Self::Scroll(p, x, y, m) => json!({"scroll":{"_0":p,"x":x,"y":y,"modifiers":m}}),
            Self::Text(text) => json!({"text":{"_0":text}}),
            Self::Key(k, d, r, m) => {
                json!({"key":{"code":k.mac,"down":d,"repeatKey":r,"modifiers":m}})
            }
        }
    }
}

pub fn flags(m: Modifiers) -> u8 {
    m.shift as u8
        | (m.control as u8) << 1
        | (m.alt as u8) << 2
        | (m.platform as u8) << 3
        | (m.function as u8) << 5
}

pub const MODIFIERS: [(u8, Key); 5] = [
    (
        1,
        Key {
            mac: 56,
            hid: 225,
            sym: 0xffe1,
        },
    ),
    (
        2,
        Key {
            mac: 59,
            hid: 224,
            sym: 0xffe3,
        },
    ),
    (
        4,
        Key {
            mac: 58,
            hid: 226,
            sym: 0xffe9,
        },
    ),
    (
        8,
        Key {
            mac: 55,
            hid: 227,
            sym: 0xffe4,
        },
    ),
    (
        32,
        Key {
            mac: 63,
            hid: 0,
            sym: 0,
        },
    ),
];

const KEYS: &str = "abcdefghijklmnopqrstuvwxyz1234567890-=[]\\;'\x60,./";
const SHIFT: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZ!@#$%^&*()_+{}|:\"~<>?";

pub fn key(stroke: &Keystroke) -> Option<Key> {
    let name = stroke.key.as_str();
    let (mac, hid, sym) = match name {
        "enter" | "return" => (36, 40, 0xff0d),
        "escape" => (53, 41, 0xff1b),
        "backspace" => (51, 42, 0xff08),
        "tab" => (48, 43, 0xff09),
        "space" => (49, 44, 32),
        "numpadenter" | "kp_enter" => (76, 88, 0xff8d),
        "numpaddivide" | "kp_divide" | "divide" => (75, 84, 0xffaf),
        "numpadmultiply" | "kp_multiply" | "multiply" => (67, 85, 0xffaa),
        "numpadsubtract" | "kp_subtract" | "subtract" => (78, 86, 0xffad),
        "numpadadd" | "kp_add" | "add" => (69, 87, 0xffab),
        "numpaddecimal" | "kp_decimal" | "decimal" => (65, 99, 0xffae),
        "numpadequal" | "kp_equal" | "equal" => (81, 103, 0xffbd),
        "capslock" | "caps_lock" => (57, 57, 0xffe5),
        name if name.starts_with("numpad") || name.starts_with("kp_") => {
            let digit = name
                .strip_prefix("numpad")
                .or_else(|| name.strip_prefix("kp_"))?
                .parse::<usize>()
                .ok()?;
            let mac = *[82, 83, 84, 85, 86, 87, 88, 89, 91, 92].get(digit)?;
            (
                mac,
                if digit == 0 { 98 } else { 88 + digit as u16 },
                0xffb0 + digit as u32,
            )
        }
        "print" | "printscreen" => (105, 70, 0xff61),
        "insert" => (114, 73, 0xff63),
        "home" => (115, 74, 0xff50),
        "pageup" => (116, 75, 0xff55),
        "delete" => (117, 76, 0xffff),
        "end" => (119, 77, 0xff57),
        "pagedown" => (121, 78, 0xff56),
        "right" => (124, 79, 0xff53),
        "left" => (123, 80, 0xff51),
        "down" => (125, 81, 0xff54),
        "up" => (126, 82, 0xff52),
        _ if name.starts_with('f') && name.len() > 1 => {
            let index = name[1..].parse::<usize>().ok()?.checked_sub(1)?;
            (
                *[
                    122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64,
                    79, 80, 90,
                ]
                .get(index)?,
                if index < 12 {
                    58 + index as u16
                } else {
                    104 + (index - 12) as u16
                },
                0xffbe + index as u32,
            )
        }
        _ => {
            const MAC: &[u16] = &[
                0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13,
                7, 16, 6, 18, 19, 20, 21, 23, 22, 26, 28, 25, 29, 27, 24, 33, 30, 42, 41, 39, 50,
                43, 47, 44,
            ];
            let ch = name.chars().next()?;
            if name.chars().count() != 1 {
                return None;
            }
            let shifted = stroke.modifiers.shift.then(|| KEYS.find(ch)).flatten();
            let symbol = stroke
                .key_char
                .as_deref()
                .and_then(|s| s.chars().next())
                .filter(|c| !c.is_control())
                .or_else(|| shifted.map(|i| SHIFT.as_bytes()[i] as char))
                .unwrap_or(ch);
            let sym = if symbol as u32 <= 255 {
                symbol as u32
            } else {
                0x1000000 | symbol as u32
            };
            let i = KEYS.find(ch).or_else(|| SHIFT.find(ch))?;
            let hid = match i {
                0..36 => i + 4,
                36..41 => i + 9,
                _ => i + 10,
            };
            (MAC[i], hid as u16, sym)
        }
    };
    Some(Key { mac, hid, sym })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shifted_punctuation_keeps_physical_codes_but_sends_the_typed_keysym() {
        let k = key(&Keystroke {
            key: ";".into(),
            key_char: Some(":".into()),
            ..Default::default()
        })
        .unwrap();
        assert_eq!((k.mac, k.hid, k.sym), (41, 51, 58));
        assert_eq!(
            Input::Key(k, true, false, 1).native(),
            json!({"key":{"code":41,"down":true,"repeatKey":false,"modifiers":1}})
        );
        let shortcut = key(&Keystroke {
            key: "1".into(),
            modifiers: Modifiers {
                shift: true,
                control: true,
                ..Default::default()
            },
            ..Default::default()
        })
        .unwrap();
        assert_eq!((shortcut.mac, shortcut.hid, shortcut.sym), (18, 30, 33));
    }
}
