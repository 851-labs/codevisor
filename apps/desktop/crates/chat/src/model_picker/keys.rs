use gpui::{App, Context, Div, Global, KeyBinding, KeyDownEvent, Modifiers, Window, prelude::*};
use gpui_component::input::{
    DeleteToEndOfLine, Enter, Escape, IndentInline, MoveDown, MoveEnd, MoveHome, MoveUp,
    OutdentInline,
};

use super::ModelPicker;
use crate::navigation::Move;

const CONTEXT: &str = "ModelPicker";

struct Bindings;

impl Global for Bindings {}

pub(super) fn install(cx: &mut App) {
    if !cx.has_global::<Bindings>() {
        cx.set_global(Bindings);
        cx.bind_keys(navigation());
    }
}

fn navigation() -> [KeyBinding; 4] {
    [
        KeyBinding::new("ctrl-j", MoveDown, Some(CONTEXT)),
        KeyBinding::new("ctrl-n", MoveDown, Some(CONTEXT)),
        KeyBinding::new("ctrl-k", MoveUp, Some(CONTEXT)),
        KeyBinding::new("ctrl-p", MoveUp, Some(CONTEXT)),
    ]
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Command {
    Navigate(Move),
    Tab { reverse: bool },
    Dismiss,
    Accept,
    Favorite,
    Space,
}

pub(super) fn bindings(view: Div, cx: &Context<ModelPicker>) -> Div {
    view.key_context(CONTEXT)
        .capture_action(cx.listener(|this, _: &MoveDown, w, cx| {
            this.command(Command::Navigate(Move::Down), w, cx);
        }))
        .capture_action(cx.listener(|this, _: &MoveUp, w, cx| {
            this.command(Command::Navigate(Move::Up), w, cx);
        }))
        .capture_action(cx.listener(|this, _: &MoveHome, w, cx| {
            if !w.modifiers().modified() {
                this.command(Command::Navigate(Move::First), w, cx);
            }
        }))
        .capture_action(cx.listener(|this, _: &MoveEnd, w, cx| {
            if !w.modifiers().modified() {
                this.command(Command::Navigate(Move::Last), w, cx);
            }
        }))
        .capture_action(cx.listener(|this, _: &DeleteToEndOfLine, w, cx| {
            if w.modifiers() == Modifiers::control() {
                this.command(Command::Navigate(Move::Up), w, cx);
            }
        }))
        .capture_action(cx.listener(|this, _: &Escape, w, cx| {
            this.command(Command::Dismiss, w, cx);
        }))
        .capture_action(cx.listener(|this, enter: &Enter, w, cx| {
            if !enter.shift && !enter.secondary {
                this.command(Command::Accept, w, cx);
            }
        }))
        .capture_action(cx.listener(|this, _: &IndentInline, w, cx| {
            this.command(Command::Tab { reverse: false }, w, cx);
        }))
        .capture_action(cx.listener(|this, _: &OutdentInline, w, cx| {
            this.command(Command::Tab { reverse: true }, w, cx);
        }))
        .capture_key_down(cx.listener(|this, event: &KeyDownEvent, w, cx| {
            let key = &event.keystroke;
            let secondary = Modifiers::secondary_key(cx);
            if let Some(command) = shortcut(&key.key, key.modifiers, secondary, event.is_held) {
                this.command(command, w, cx);
            }
        }))
}

fn shortcut(key: &str, modifiers: Modifiers, secondary: Modifiers, held: bool) -> Option<Command> {
    if modifiers
        == (Modifiers {
            shift: true,
            ..secondary
        })
        && key.eq_ignore_ascii_case("f")
    {
        return (!held).then_some(Command::Favorite);
    }
    if key == "tab" && modifiers == Modifiers::shift() {
        return Some(Command::Tab { reverse: true });
    }
    if modifiers.modified() {
        return None;
    }
    match key {
        "up" => Some(Command::Navigate(Move::Up)),
        "down" => Some(Command::Navigate(Move::Down)),
        "home" => Some(Command::Navigate(Move::First)),
        "end" => Some(Command::Navigate(Move::Last)),
        "escape" => Some(Command::Dismiss),
        "enter" if !held => Some(Command::Accept),
        "tab" => Some(Command::Tab { reverse: false }),
        "space" if !held => Some(Command::Space),
        _ => None,
    }
}

impl ModelPicker {
    fn command(&mut self, command: Command, window: &mut Window, cx: &mut Context<Self>) {
        if self.search.read(cx).is_composing() {
            return;
        }
        match command {
            Command::Navigate(movement) => self.results.navigate(movement),
            Command::Tab { reverse } => self.results.tab(reverse),
            Command::Dismiss => cx.emit(super::PickerEvent::Dismiss),
            Command::Space if !self.results.star_focused => return,
            Command::Accept if !self.results.star_focused => {
                if let Some(index) = self.results.index() {
                    self.choose(index, cx);
                }
            }
            Command::Favorite | Command::Accept | Command::Space => {
                let Some(key) = self.results.active().and_then(|row| row.key.clone()) else {
                    return;
                };
                self.toggle(key, window, cx);
            }
        }
        self.parked_pointer = Some(window.mouse_position());
        self.reveal();
        cx.stop_propagation();
        window.prevent_default();
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{KeyContext, Keymap, Keystroke};

    #[test]
    fn favorite_shortcuts_require_the_platform_modifier_and_ignore_held_keys() {
        for secondary in [Modifiers::command(), Modifiers::control()] {
            let favorite = Modifiers {
                shift: true,
                ..secondary
            };
            assert_eq!(
                shortcut("F", favorite, secondary, false),
                Some(Command::Favorite)
            );
            assert_eq!(shortcut("f", favorite, secondary, true), None);
            assert_eq!(shortcut("f", secondary, secondary, false), None);
            assert_eq!(shortcut("f", Modifiers::shift(), secondary, false), None);
            assert_eq!(shortcut("enter", secondary, secondary, false), None);
            assert_eq!(
                shortcut("tab", Modifiers::shift(), secondary, false),
                Some(Command::Tab { reverse: true })
            );
            assert_eq!(shortcut("j", Modifiers::none(), secondary, false), None);
        }
    }

    #[test]
    fn navigation_takes_precedence_over_desktop_shortcuts_only_inside_model_search() {
        let mut keymap = Keymap::new(navigation().into());
        let contexts =
            ["Desktop", CONTEXT, "Input"].map(|context| KeyContext::parse(context).unwrap());
        for key in ["ctrl-j", "ctrl-n", "ctrl-p", "ctrl-k"] {
            keymap.add_bindings([KeyBinding::new(key, Escape, Some("Desktop && !Terminal"))]);
            let input = [Keystroke::parse(key).unwrap()];
            let (menu, _) = keymap.bindings_for_input(&input, &contexts);
            if matches!(key, "ctrl-j" | "ctrl-n") {
                assert!(menu[0].action().partial_eq(&MoveDown));
            } else {
                assert!(menu[0].action().partial_eq(&MoveUp));
            }
            let (desktop, _) = keymap.bindings_for_input(&input, &contexts[..1]);
            assert_eq!(desktop.len(), 1);
            assert!(desktop[0].action().partial_eq(&Escape));
        }
    }
}
