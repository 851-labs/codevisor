use gpui::{App, Context, Div, Global, KeyBinding, KeyDownEvent, Modifiers, Window, prelude::*};
use gpui_component::input::{
    DeleteToEndOfLine, Enter, Escape, IndentInline, MoveDown, MoveEnd, MoveHome, MoveUp,
    OutdentInline,
};

use super::Move;

const CONTEXT: &str = "ProjectPicker";

struct Bindings;
impl Global for Bindings {}

pub(crate) fn install(cx: &mut App) {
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
pub(crate) enum Command {
    Move(Move),
    Accept,
    Dismiss,
    Favorite,
    Tab,
    BackTab,
    Space,
}

pub(crate) trait MenuHost: Sized + 'static {
    fn composing(&self, cx: &App) -> bool;
    fn command(&mut self, command: Command, window: &mut Window, cx: &mut Context<Self>) -> bool;
}

pub(crate) fn bindings<T: MenuHost>(view: Div, cx: &Context<T>) -> Div {
    view.key_context(CONTEXT)
        .capture_action(
            cx.listener(|this, _: &MoveUp, w, cx| dispatch(this, Command::Move(Move::Up), w, cx)),
        )
        .capture_action(
            cx.listener(|this, _: &MoveDown, w, cx| {
                dispatch(this, Command::Move(Move::Down), w, cx)
            }),
        )
        .capture_action(cx.listener(|this, _: &MoveHome, w, cx| {
            if !w.modifiers().modified() {
                dispatch(this, Command::Move(Move::First), w, cx)
            }
        }))
        .capture_action(cx.listener(|this, _: &MoveEnd, w, cx| {
            if !w.modifiers().modified() {
                dispatch(this, Command::Move(Move::Last), w, cx)
            }
        }))
        .capture_action(cx.listener(|this, _: &DeleteToEndOfLine, w, cx| {
            if w.modifiers() == Modifiers::control() {
                dispatch(this, Command::Move(Move::Up), w, cx)
            }
        }))
        .capture_action(
            cx.listener(|this, _: &Escape, w, cx| dispatch(this, Command::Dismiss, w, cx)),
        )
        .capture_action(cx.listener(|this, enter: &Enter, w, cx| {
            if !enter.shift && !enter.secondary {
                dispatch(this, Command::Accept, w, cx)
            }
        }))
        .capture_action(
            cx.listener(|this, _: &IndentInline, w, cx| dispatch(this, Command::Tab, w, cx)),
        )
        .capture_action(
            cx.listener(|this, _: &OutdentInline, w, cx| dispatch(this, Command::BackTab, w, cx)),
        )
        .capture_key_down(cx.listener(|this, event: &KeyDownEvent, w, cx| {
            let key = &event.keystroke;
            let secondary = Modifiers::secondary_key(cx);
            if let Some(command) = shortcut(&key.key, key.modifiers, secondary, event.is_held) {
                dispatch(this, command, w, cx);
            }
        }))
}

fn dispatch<T: MenuHost>(host: &mut T, command: Command, window: &mut Window, cx: &mut Context<T>) {
    if host.composing(cx) || !host.command(command, window, cx) {
        return;
    }
    window.prevent_default();
    cx.stop_propagation();
    cx.notify();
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
        return Some(Command::BackTab);
    }
    if modifiers.modified() {
        return None;
    }
    match key {
        "up" => Some(Command::Move(Move::Up)),
        "down" => Some(Command::Move(Move::Down)),
        "home" => Some(Command::Move(Move::First)),
        "end" => Some(Command::Move(Move::Last)),
        "escape" => Some(Command::Dismiss),
        "enter" if !held => Some(Command::Accept),
        "tab" => Some(Command::Tab),
        "space" if !held => Some(Command::Space),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn favorites_use_the_platform_shortcut_without_claiming_text_or_modified_navigation() {
        for secondary in [Modifiers::command(), Modifiers::control()] {
            let keys = Modifiers {
                shift: true,
                ..secondary
            };
            assert_eq!(
                shortcut("F", keys, secondary, false),
                Some(Command::Favorite)
            );
            assert_eq!(shortcut("f", keys, secondary, true), None);
            assert_eq!(shortcut("f", secondary, secondary, false), None);
            assert_eq!(shortcut("f", Modifiers::shift(), secondary, false), None);
            assert_eq!(shortcut("enter", secondary, secondary, false), None);
            assert_eq!(shortcut("up", keys, secondary, false), None);
            assert_eq!(shortcut("j", Modifiers::none(), secondary, false), None);
        }
    }

    #[test]
    fn menu_navigation_takes_precedence_only_while_the_picker_has_focus() {
        use gpui::{KeyContext, Keymap, Keystroke};

        let mut keymap = Keymap::new(navigation().into());
        let keys = ["ctrl-j", "ctrl-n", "ctrl-k", "ctrl-p"];
        keymap.add_bindings(
            keys.map(|key| KeyBinding::new(key, Escape, Some("Desktop && !Terminal"))),
        );
        let contexts = ["Desktop", CONTEXT, "Input"].map(|s| KeyContext::parse(s).unwrap());
        for key in keys {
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
