use desktop_ui::choices::Movement;
use gpui::{KeybindingKeystroke, Keystroke, Modifiers};

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Key {
    Move(Movement),
    Accept,
    Cancel,
    Select(usize),
}

impl Key {
    pub fn resolve<'a>(
        stroke: &Keystroke,
        shortcuts: impl Iterator<Item = (usize, &'a KeybindingKeystroke)>,
        mac: bool,
    ) -> Option<Self> {
        let modifiers = Modifiers {
            function: false,
            ..stroke.modifiers
        };
        let key = stroke.key.as_str();
        if modifiers == Modifiers::none() {
            return match key {
                "enter" | "return" => Some(Self::Accept),
                "escape" => Some(Self::Cancel),
                _ => Movement::resolve(key, modifiers).map(Self::Move),
            };
        }
        if toggles_palette(key, modifiers, mac) {
            return Some(Self::Cancel);
        }
        for (index, shortcut) in shortcuts {
            if stroke.should_match(shortcut) {
                return Some(Self::Select(index));
            }
        }
        Movement::resolve(key, modifiers).map(Self::Move)
    }
}

fn toggles_palette(key: &str, modifiers: Modifiers, mac: bool) -> bool {
    if mac {
        key == "k" && (modifiers == Modifiers::command() || modifiers == Modifiers::command_shift())
    } else {
        (key == "k" && modifiers == Modifiers::control())
            || (key == "p" && modifiers == Modifiers::control_shift())
    }
}

pub(crate) fn label(shortcut: &KeybindingKeystroke, mac: bool) -> String {
    let modifiers = shortcut.modifiers();
    let mut label = String::new();
    for (enabled, symbol, name) in [
        (modifiers.control, "⌃", "Ctrl+"),
        (modifiers.alt, "⌥", "Alt+"),
        (modifiers.shift, "⇧", "Shift+"),
        (modifiers.platform, "⌘", "Super+"),
    ] {
        if enabled {
            label.push_str(if mac { symbol } else { name });
        }
    }
    let arrow = match (mac, shortcut.key()) {
        (true, "left") => Some('←'),
        (true, "right") => Some('→'),
        (true, "up") => Some('↑'),
        (true, "down") => Some('↓'),
        _ => None,
    };
    if let Some(symbol) = arrow {
        label.push(symbol);
    } else {
        label.push_str(&shortcut.key().to_uppercase());
    }
    label
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stroke(text: &'static str) -> Keystroke {
        Keystroke::parse(text).unwrap()
    }

    #[test]
    fn navigation_clamps_instead_of_wrapping_and_preserves_modified_editing_keys() {
        for (input, from, expected) in [
            ("up", 0, 0),
            ("down", 2, 2),
            ("ctrl-j", 0, 1),
            ("ctrl-n", 1, 2),
            ("ctrl-k", 2, 1),
            ("ctrl-p", 1, 0),
            ("home", 2, 0),
            ("end", 0, 2),
        ] {
            let Some(Key::Move(movement)) = Key::resolve(&stroke(input), std::iter::empty(), true)
            else {
                panic!("missing navigation for {input}");
            };
            assert_eq!(movement.clamped(from, 3), expected, "{input}");
        }
        assert_eq!(Movement::Last.clamped(0, 0), 0);
        for key in ["shift-down", "alt-up", "ctrl-home", "cmd-a", "shift-enter"] {
            assert_eq!(Key::resolve(&stroke(key), std::iter::empty(), true), None);
        }
    }

    #[test]
    fn palette_shortcuts_dismiss_even_when_a_result_has_the_same_shortcut() {
        for (mac, chord) in [
            (true, "cmd-k"),
            (true, "cmd-shift-k"),
            (false, "ctrl-k"),
            (false, "ctrl-shift-p"),
        ] {
            let key = stroke(chord);
            let binding = KeybindingKeystroke::from_keystroke(key.clone());
            for result in [None, Some((7, &binding))] {
                assert_eq!(
                    Key::resolve(&key, result.into_iter(), mac),
                    Some(Key::Cancel),
                    "{chord}"
                );
            }
        }
    }

    #[test]
    fn typing_and_unrelated_modified_keys_do_not_dismiss_the_palette() {
        for (mac, other, extra) in [
            (true, "ctrl-shift-p", "cmd-alt-shift-k"),
            (false, "cmd-shift-k", "ctrl-alt-shift-p"),
        ] {
            for key in ["k", "p", "shift-k", "shift-p", "ctrl-shift-k", other, extra] {
                assert_eq!(
                    Key::resolve(&stroke(key), std::iter::empty(), mac),
                    None,
                    "{key}"
                );
            }
            assert_eq!(
                Key::resolve(&stroke("ctrl-p"), std::iter::empty(), mac),
                Some(Key::Move(Movement::Up))
            );
        }
    }

    #[test]
    fn displayed_shortcuts_select_visible_actions() {
        for (mac, keys, title) in [
            (true, "cmd-shift-t", "⇧⌘T"),
            (true, "cmd-alt-[", "⌥⌘["),
            (true, "cmd-alt-left", "⌥⌘←"),
            (true, "cmd-alt-right", "⌥⌘→"),
            (true, "cmd-alt-up", "⌥⌘↑"),
            (true, "cmd-alt-down", "⌥⌘↓"),
            (false, "ctrl-alt-left", "Ctrl+Alt+LEFT"),
            (false, "ctrl-shift-t", "Ctrl+Shift+T"),
            (true, "cmd-f", "⌘F"),
            (false, "ctrl-f", "Ctrl+F"),
            (true, "cmd-shift-p", "⇧⌘P"),
            (false, "ctrl-shift-m", "Ctrl+Shift+M"),
        ] {
            let key = stroke(keys);
            let binding = KeybindingKeystroke::from_keystroke(key.clone());
            assert_eq!(label(&binding, mac), title);
            assert_eq!(
                Key::resolve(&key, [(7, &binding)].into_iter(), mac),
                Some(Key::Select(7))
            );
            assert_eq!(Key::resolve(&key, std::iter::empty(), mac), None);
        }
    }
}
