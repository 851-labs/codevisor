use super::{Event, MachinePicker, Target, results::Move};
use gpui::{
    App, Context, Div, Focusable, Global, KeyBinding, KeyDownEvent, Modifiers, Window, prelude::*,
};
use gpui_component::input::{
    DeleteToEndOfLine, Enter, Escape, IndentInline, MoveDown, MoveEnd, MoveHome, MoveUp,
    OutdentInline,
};

const CONTEXT: &str = "MachinePicker";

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

enum Command {
    Navigate(Move),
    Tab { reverse: bool },
    Accept,
    Dismiss,
    Favorite,
    Refresh,
    Space,
}

pub(super) fn bindings(view: Div, cx: &Context<MachinePicker>) -> Div {
    view.key_context(CONTEXT)
        .capture_action(cx.listener(|this, _: &MoveUp, w, cx| {
            this.command(Command::Navigate(Move::Up), w, cx);
        }))
        .capture_action(cx.listener(|this, _: &MoveDown, w, cx| {
            this.command(Command::Navigate(Move::Down), w, cx);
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
        .capture_action(cx.listener(|this, _: &IndentInline, w, cx| {
            this.command(Command::Tab { reverse: false }, w, cx);
        }))
        .capture_action(cx.listener(|this, _: &OutdentInline, w, cx| {
            this.command(Command::Tab { reverse: true }, w, cx);
        }))
        .capture_action(cx.listener(|this, enter: &Enter, w, cx| {
            if !enter.shift && !enter.secondary {
                this.command(Command::Accept, w, cx);
            }
        }))
        .capture_action(cx.listener(|this, _: &Escape, w, cx| {
            this.command(Command::Dismiss, w, cx);
        }))
        .capture_key_down(cx.listener(|this, event: &KeyDownEvent, w, cx| {
            let key = &event.keystroke;
            let primary = Modifiers::secondary_key(cx);
            let favorite = Modifiers {
                shift: true,
                ..primary
            };
            let command = match key.key.as_str() {
                "f" | "F" if key.modifiers == favorite => Command::Favorite,
                "r" | "R" if key.modifiers == primary => Command::Refresh,
                "space" if !key.modifiers.modified() => Command::Space,
                _ => return,
            };
            if !event.is_held {
                this.command(command, w, cx);
            }
        }))
}

impl MachinePicker {
    fn command(&mut self, command: Command, w: &mut Window, cx: &mut Context<Self>) {
        if self.search.read(cx).is_composing() || !self.focus_handle(cx).is_focused(w) {
            return;
        }
        match command {
            Command::Navigate(movement) => self.results.navigate(movement),
            Command::Tab { reverse } => self.results.tab(reverse),
            Command::Dismiss => cx.emit(Event::Dismiss),
            Command::Refresh => self.request_refresh(cx),
            Command::Favorite => {
                let Some(choice) = self.results.active.as_ref().and_then(Target::choice) else {
                    return;
                };
                self.activate(&Target::Star(choice.clone()), w, cx);
            }
            Command::Space if !matches!(self.results.active, Some(Target::Star(_))) => return,
            Command::Accept | Command::Space => {
                if let Some(target) = self.results.active.clone() {
                    self.activate(&target, w, cx);
                }
            }
        }
        self.parked_pointer = Some(w.mouse_position());
        self.reveal();
        cx.stop_propagation();
        w.prevent_default();
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{KeyContext, Keymap, Keystroke};

    #[test]
    fn machine_navigation_only_overrides_desktop_shortcuts_inside_the_picker() {
        let mut keymap = Keymap::new(navigation().into());
        let contexts = ["Desktop", CONTEXT, "Input"].map(|s| KeyContext::parse(s).unwrap());
        for key in ["ctrl-j", "ctrl-n", "ctrl-k", "ctrl-p"] {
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
