use gpui::{App, Context, Entity, KeyDownEvent, Modifiers, Window};
use gpui_component::input::{Escape, InputEvent, InputState};

use super::{Browser, Destination, Mode};

#[derive(Debug, PartialEq, Eq)]
enum Command<'a> {
    GoTo,
    Create,
    Hidden,
    Parent,
    Choose,
    Move(&'a str),
    Cancel,
}

fn shortcut<'a>(
    mode: Mode,
    key: &'a str,
    modifiers: Modifiers,
    secondary: Modifiers,
    held: bool,
) -> Option<Command<'a>> {
    if !modifiers.modified() && key == "escape" {
        return Some(Command::Cancel);
    }
    if mode != Mode::Browse {
        return None;
    }
    if !modifiers.modified() {
        return match key {
            "enter" if !held => Some(Command::Choose),
            "up" | "down" | "left" | "right" => Some(Command::Move(key)),
            _ => None,
        };
    }
    if modifiers == secondary && key == "up" {
        return Some(Command::Parent);
    }
    if held
        || modifiers
            != (Modifiers {
                shift: true,
                ..secondary
            })
    {
        return None;
    }
    match key {
        "g" | "G" => Some(Command::GoTo),
        "n" | "N" => Some(Command::Create),
        "." | ">" => Some(Command::Hidden),
        _ => None,
    }
}

impl Browser {
    fn composing(&self, cx: &App) -> bool {
        match self.mode {
            Mode::GoTo => self.path.read(cx).is_composing(),
            Mode::Create => self.name.read(cx).is_composing(),
            Mode::Browse => false,
        }
    }

    pub(super) fn on_escape(&mut self, _: &Escape, window: &mut Window, cx: &mut Context<Self>) {
        if !self.composing(cx) {
            self.cancel(cx);
            window.prevent_default();
            cx.stop_propagation();
        }
    }

    pub(super) fn on_input(
        &mut self,
        input: &Entity<InputState>,
        event: &InputEvent,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match event {
            InputEvent::PressEnter {
                secondary: false,
                shift: false,
            } if !self.composing(cx) => match self.mode {
                Mode::Create if input == &self.name => self.create(cx),
                Mode::GoTo if input == &self.path => self.go(cx),
                _ => {}
            },
            InputEvent::Change => {
                self.error = None;
                if self.mode == Mode::GoTo {
                    self.loading = None;
                }
                cx.notify();
            }
            _ => {}
        }
    }

    pub(super) fn on_key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.writing.is_some() || self.composing(cx) {
            return;
        }
        let key = &event.keystroke;
        let Some(command) = shortcut(
            self.mode,
            &key.key,
            key.modifiers,
            Modifiers::secondary_key(cx),
            event.is_held,
        ) else {
            return;
        };
        match command {
            Command::Cancel => self.cancel(cx),
            Command::GoTo => self.edit(Mode::GoTo, window, cx),
            Command::Create => self.edit(Mode::Create, window, cx),
            Command::Hidden => self.toggle_hidden(cx),
            Command::Parent if !self.busy() => self.up(cx),
            Command::Parent => {}
            Command::Choose => self.choose(cx),
            Command::Move(direction) => {
                if let Some(path) = self.trail.move_selection(direction) {
                    self.list(path, Destination::Child, cx);
                }
                cx.notify();
            }
        }
        window.prevent_default();
        cx.stop_propagation();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remote_folder_shortcuts_use_only_the_platform_modifiers() {
        for secondary in [Modifiers::command(), Modifiers::control()] {
            let shift = Modifiers {
                shift: true,
                ..secondary
            };
            assert_eq!(
                shortcut(Mode::Browse, "up", secondary, secondary, false),
                Some(Command::Parent)
            );
            for (key, expected) in [
                ("G", Command::GoTo),
                ("n", Command::Create),
                (".", Command::Hidden),
                (">", Command::Hidden),
            ] {
                assert_eq!(
                    shortcut(Mode::Browse, key, shift, secondary, false),
                    Some(expected)
                );
                assert_eq!(shortcut(Mode::Browse, key, shift, secondary, true), None);
                assert_eq!(
                    shortcut(Mode::Browse, key, secondary, secondary, false),
                    None
                );
            }
            for key in ["up", "down", "left", "right", "enter", "escape"] {
                assert_eq!(
                    shortcut(Mode::Browse, key, Modifiers::alt(), secondary, false),
                    None
                );
            }
        }
    }

    #[test]
    fn escape_leaves_the_editor_but_typing_and_cursor_movement_stay_in_it() {
        let plain =
            |mode, key, held| shortcut(mode, key, Modifiers::none(), Modifiers::control(), held);
        for mode in [Mode::GoTo, Mode::Create] {
            assert_eq!(plain(mode, "escape", false), Some(Command::Cancel));
            for key in ["enter", "up", "left", "right", "n"] {
                assert_eq!(plain(mode, key, false), None);
            }
        }
        assert_eq!(
            plain(Mode::Browse, "right", true),
            Some(Command::Move("right"))
        );
        assert_eq!(plain(Mode::Browse, "enter", true), None);
        assert_eq!(plain(Mode::Browse, "enter", false), Some(Command::Choose));
    }
}
