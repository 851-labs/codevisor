use gpui::{
    Context, Entity, Focusable, InputPreference, Keystroke, KeystrokeEvent, Modifiers,
    Subscription, Window,
};
use gpui_component::input::{InputEvent, InputState};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Movement {
    Up,
    Down,
    First,
    Last,
}

impl Movement {
    pub fn listen<T: 'static>(
        input: &Entity<InputState>,
        cx: &mut Context<T>,
        apply: fn(&mut T, Self, &mut Window, &mut Context<T>) -> bool,
    ) -> Subscription {
        let mut keys = None;
        cx.subscribe(input, move |_, input, event: &InputEvent, cx| match event {
            InputEvent::Focus if keys.is_none() => {
                let input = input.downgrade();
                let listener = cx.listener(move |view, event: &KeystrokeEvent, window, cx| {
                    let Some(movement) = Self::inline(&event.keystroke, cfg!(target_os = "macos"))
                    else {
                        return;
                    };
                    let Some(input) = input.upgrade() else { return };
                    let input = input.read(cx);
                    if event.input_preference != InputPreference::CharacterInput
                        && input.focus_handle(cx).is_focused(window)
                        && !input.is_composing()
                        && apply(view, movement, window, cx)
                    {
                        cx.stop_propagation();
                        window.prevent_default();
                    }
                });
                keys = Some(cx.intercept_keystrokes(listener));
            }
            InputEvent::Blur => keys = None,
            _ => {}
        })
    }

    pub fn resolve(key: &str, modifiers: Modifiers) -> Option<Self> {
        if modifiers == Modifiers::control() {
            return match key {
                "j" | "n" => Some(Self::Down),
                "k" | "p" => Some(Self::Up),
                _ => None,
            };
        }
        if modifiers != Modifiers::none() {
            return None;
        }
        match key {
            "up" => Some(Self::Up),
            "down" => Some(Self::Down),
            "home" => Some(Self::First),
            "end" => Some(Self::Last),
            _ => None,
        }
    }

    fn inline(stroke: &Keystroke, mac: bool) -> Option<Self> {
        let modifiers = Modifiers {
            function: false,
            ..stroke.modifiers
        };
        if !mac && modifiers == Modifiers::control() && matches!(stroke.key.as_str(), "k" | "n") {
            return None;
        }
        Self::resolve(&stroke.key, modifiers)
    }

    pub fn clamped(self, current: usize, count: usize) -> usize {
        let last = count.saturating_sub(1);
        match self {
            Self::Up => current.saturating_sub(1).min(last),
            Self::Down => current.saturating_add(1).min(last),
            Self::First => 0,
            Self::Last => last,
        }
    }

    pub fn cycle(self, current: usize, count: usize) -> usize {
        let last = count.saturating_sub(1);
        match self {
            Self::Up if current == 0 => last,
            Self::Down if current >= last => 0,
            _ => self.clamped(current, count),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn movement(key: &'static str, mac: bool) -> Option<Movement> {
        Movement::inline(&Keystroke::parse(key).unwrap(), mac)
    }

    #[test]
    fn inline_choices_wrap_and_reach_the_first_and_last_filtered_rows() {
        for key in ["down", "ctrl-j", "ctrl-n"] {
            let next = movement(key, true).unwrap();
            assert_eq!(next.cycle(0, 3), 1);
            assert_eq!(next.cycle(2, 3), 0);
        }
        for key in ["up", "ctrl-p", "ctrl-k"] {
            let previous = movement(key, true).unwrap();
            assert_eq!(previous.cycle(0, 3), 2);
            assert_eq!(previous.cycle(1, 3), 0);
        }
        for mac in [true, false] {
            assert_eq!(movement("home", mac).unwrap().cycle(2, 3), 0);
            assert_eq!(movement("end", mac).unwrap().cycle(1, 3), 2);
            for key in ["up", "down", "ctrl-j", "ctrl-p", "end", "home"] {
                let movement = movement(key, mac).unwrap();
                assert_eq!(movement.cycle(0, 0), 0);
                assert_eq!(movement.cycle(0, 1), 0);
            }
        }
    }

    #[test]
    fn platform_commands_and_modified_editing_keys_pass_through() {
        for key in ["ctrl-n", "ctrl-k", "ctrl-shift-p"] {
            assert_eq!(movement(key, false), None);
        }
        for mac in [true, false] {
            for key in [
                "n",
                "j",
                "p",
                "k",
                "cmd-n",
                "cmd-k",
                "shift-down",
                "alt-up",
                "ctrl-home",
                "shift-end",
                "ctrl-alt-p",
            ] {
                assert_eq!(movement(key, mac), None, "{key}");
            }
        }
    }
}
