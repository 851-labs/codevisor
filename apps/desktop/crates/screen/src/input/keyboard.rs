use super::{Input, KEYS, Key, MODIFIERS, SHIFT, flags, key};
use gpui::{Keystroke, Modifiers};
use std::collections::BTreeMap;

#[derive(Default)]
pub(crate) struct Keyboard {
    held: BTreeMap<String, Option<Key>>,
    pub modifiers: u8,
}

fn physical(name: &str) -> String {
    if name.len() == 1
        && let Some(i) = SHIFT.find(name)
    {
        return (KEYS.as_bytes()[i] as char).to_string();
    }
    name.to_owned()
}

fn simulator_key(stroke: &Keystroke) -> Option<(Key, bool)> {
    if stroke.key.len() > 1
        && let Some(k) = key(stroke).filter(|k| k.hid != 0)
    {
        return Some((k, false));
    }
    let typed = stroke.key_char.as_deref().unwrap_or(&stroke.key);
    if typed.len() == 1 && (KEYS.contains(typed) || SHIFT.contains(typed) || typed == " ") {
        let actual = Keystroke {
            key: if typed == " " {
                "space".into()
            } else {
                typed.into()
            },
            ..Default::default()
        };
        return Some((key(&actual)?, SHIFT.contains(typed)));
    }
    key(stroke).filter(|k| k.hid != 0).map(|k| (k, false))
}

fn synthesized_text(stroke: &Keystroke) -> Option<&str> {
    if stroke.modifiers.platform || stroke.modifiers.control {
        return None;
    }
    let raw = stroke.key.as_str();
    if raw.len() > 1 && key(stroke).is_some() {
        return None;
    }
    let text = stroke
        .key_char
        .as_deref()
        .or_else(|| (!raw.is_ascii() && raw.chars().count() == 1).then_some(raw))?;
    if text.is_empty() || text.chars().any(char::is_control) {
        return None;
    }
    (text.len() > 1 || (raw.chars().count() == 1 && physical(raw) != physical(text)))
        .then_some(text)
}

impl Keyboard {
    pub fn is_held(&self, stroke: &Keystroke) -> bool {
        self.held.contains_key(&physical(&stroke.key))
    }

    pub fn stroke(
        &mut self,
        stroke: &Keystroke,
        down: bool,
        repeat: bool,
        simulator: bool,
        caps: bool,
    ) -> Option<Vec<Input>> {
        let name = physical(&stroke.key);
        if down
            && !simulator
            && !matches!(self.held.get(&name), Some(Some(_)))
            && let Some(text) = synthesized_text(stroke)
        {
            self.held.insert(name, None);
            let mut events = self.sync(Modifiers::default(), caps, false);
            events.extend(super::ime::text_events(text));
            return Some(events);
        }
        let (pressed, shift) = if !down {
            let Some(pressed) = self.held.remove(&name)? else {
                return Some(Vec::new());
            };
            (pressed, false)
        } else if let Some(previous) = self.held.get(&name) {
            let Some(pressed) = previous else {
                return Some(Vec::new());
            };
            (*pressed, false)
        } else if repeat {
            return Some(Vec::new());
        } else if simulator {
            simulator_key(stroke)?
        } else {
            (key(stroke)?, false)
        };
        let mut modifiers = stroke.modifiers;
        if down && stroke.key.len() == 1 && SHIFT.contains(&stroke.key) {
            modifiers.shift = true;
        }
        let mut events = self.sync(modifiers, caps, simulator);
        if shift && self.modifiers & 1 == 0 {
            let shifted = self.modifiers | 1;
            let shift = MODIFIERS[0].1;
            events.extend([
                Input::Key(shift, true, false, shifted),
                Input::Key(pressed, true, false, shifted),
                Input::Key(pressed, false, false, shifted),
                Input::Key(shift, false, false, self.modifiers),
            ]);
        } else {
            if down {
                self.held.insert(name, Some(pressed));
            }
            events.push(Input::Key(pressed, down, repeat, self.modifiers));
        }
        Some(events)
    }

    pub fn sync(&mut self, m: Modifiers, caps: bool, simulator: bool) -> Vec<Input> {
        let mut events = Vec::new();
        let mut next = flags(m) | ((caps as u8) << 4);
        if simulator {
            next &= 31;
        }
        for (bit, key) in MODIFIERS {
            if (next ^ self.modifiers) & bit != 0 {
                self.modifiers ^= bit;
                events.push(Input::Key(key, next & bit != 0, false, self.modifiers));
            }
        }
        if simulator && (next ^ self.modifiers) & 16 != 0 {
            events.push(Input::Key(
                Key {
                    mac: 57,
                    hid: 57,
                    sym: 0xffe5,
                },
                caps,
                false,
                next,
            ));
        }
        self.modifiers = next;
        events
    }

    pub fn release(&mut self, simulator: bool) -> Vec<Input> {
        let mut events = std::mem::take(&mut self.held)
            .into_values()
            .flatten()
            .map(|k| Input::Key(k, false, false, self.modifiers))
            .collect::<Vec<_>>();
        events.extend(self.sync(Modifiers::default(), false, simulator));
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stroke(key: &str, typed: Option<&str>) -> Keystroke {
        Keystroke {
            key: key.into(),
            key_char: typed.map(str::to_owned),
            ..Default::default()
        }
    }

    fn hid(events: &[Input]) -> Vec<(u16, bool)> {
        events
            .iter()
            .map(|e| match e {
                Input::Key(k, down, ..) => (k.hid, *down),
                _ => panic!(),
            })
            .collect()
    }

    #[test]
    fn simulator_types_layout_characters_with_one_temporary_shift_pair() {
        let mut board = Keyboard::default();
        let input = stroke("a", Some(":"));
        assert_eq!(
            hid(&board.stroke(&input, true, false, true, false).unwrap()),
            [(225, true), (51, true), (51, false), (225, false)]
        );
        assert!(board.stroke(&input, false, false, true, false).is_none());
        assert!(
            board
                .stroke(&input, true, true, true, false)
                .unwrap()
                .is_empty()
        );
        assert!(board.release(true).is_empty());
        let mut input = stroke("1", Some("!"));
        input.modifiers.shift = true;
        assert_eq!(
            hid(&board.stroke(&input, true, false, true, false).unwrap()),
            [(225, true), (30, true)]
        );
        assert_eq!(hid(&board.release(true)), [(30, false), (225, false)]);
    }

    #[test]
    fn folded_shift_symbols_keep_the_shift_modifier_and_key_lifetime() {
        for simulator in [false, true] {
            let mut board = Keyboard::default();
            let input = stroke("!", Some("!"));
            let down = board.stroke(&input, true, false, simulator, false).unwrap();
            assert_eq!(hid(&down), [(225, true), (30, true)]);
            assert!(matches!(
                down[1],
                Input::Key(Key { sym: 33, .. }, true, false, 1)
            ));
            let repeated = board.stroke(&input, true, true, simulator, false).unwrap();
            assert!(matches!(
                repeated.as_slice(),
                [Input::Key(_, true, true, 1)]
            ));
            assert_eq!(hid(&board.release(simulator)), [(30, false), (225, false)]);
        }
    }

    #[test]
    fn keypad_and_function_keys_with_characters_keep_their_hardware_codes() {
        let keypad = stroke("divide", Some("/"));
        assert_eq!(simulator_key(&keypad).unwrap().0.hid, 84);
        assert_eq!(key(&keypad).unwrap().sym, 0xffaf);
        assert_eq!(key(&stroke("print", None)).unwrap().sym, 0xff61);
        assert_eq!(synthesized_text(&stroke("left", Some("\u{f702}"))), None);
    }

    #[test]
    fn key_up_preserves_the_original_keysym_after_modifiers_change() {
        let mut board = Keyboard::default();
        let mut input = stroke("!", Some("!"));
        input.modifiers.shift = true;
        board.stroke(&input, true, false, false, false).unwrap();
        let release = board
            .stroke(&stroke("1", None), false, false, false, false)
            .unwrap();
        assert!(matches!(
            release.as_slice(),
            [
                Input::Key(Key { mac: 56, .. }, false, false, 0),
                Input::Key(
                    Key {
                        sym: 33,
                        mac: 18,
                        ..
                    },
                    false,
                    false,
                    0
                )
            ]
        ));
        assert!(board.release(false).is_empty());
        assert!(
            board
                .stroke(&stroke("a", None), false, false, false, false)
                .is_none()
        );
    }

    #[test]
    fn composed_text_is_never_truncated_to_the_first_scalar_or_repeated_on_key_up() {
        let mut keys = Keyboard::default();
        let input = stroke("a", Some("a\u{308}"));
        let events = keys.stroke(&input, true, false, false, false).unwrap();
        assert_eq!(events, vec![Input::Text("a\u{308}".into())]);
        assert_eq!(
            events[0].clone().native(),
            serde_json::json!({"text":{"_0":"a\u{308}"}})
        );
        assert!(
            keys.stroke(&input, false, false, false, false)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn synthesized_text_releases_held_modifiers_before_typing_and_allows_repeats() {
        let mut keyboard = Keyboard::default();
        keyboard.sync(
            Modifiers {
                control: true,
                alt: true,
                ..Default::default()
            },
            false,
            false,
        );
        let input = stroke("e", Some("€"));
        let typed = keyboard.stroke(&input, true, false, false, false).unwrap();
        assert!(matches!(typed.as_slice(),[
            Input::Key(Key { mac:59,.. },false,false,4),
            Input::Key(Key { mac:58,.. },false,false,0),
            Input::Text(text)
        ] if text == "€"));
        assert_eq!(
            keyboard.stroke(&input, true, true, false, false).unwrap(),
            vec![Input::Text("€".into())]
        );
        assert!(
            keyboard
                .stroke(&input, false, false, false, false)
                .unwrap()
                .is_empty()
        );
        assert!(keyboard.release(false).is_empty());
    }

    #[test]
    fn text_and_keypad_inputs_keep_distinct_native_hid_and_vnc_codes() {
        let mut board = Keyboard::default();
        for typed in [
            stroke("a", Some("λ")),
            stroke("λ", None),
            stroke("a", Some("x")),
        ] {
            let text = synthesized_text(&typed).unwrap();
            let events = board.stroke(&typed, true, false, false, false).unwrap();
            assert_eq!(events, vec![Input::Text(text.into())]);
            assert!(board.release(false).is_empty());
        }
        assert!(key(&stroke("λ", None)).is_none());
        let pad = key(&stroke("kp_enter", None)).unwrap();
        assert_eq!((pad.mac, pad.hid, pad.sym), (76, 88, 0xff8d));
        assert_eq!(key(&stroke("numpad0", None)).unwrap().hid, 98);
        assert_eq!(key(&stroke("f20", None)).unwrap().mac, 90);
        assert!(key(&stroke("numpad13", None)).is_none());
    }
}
