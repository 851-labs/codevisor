use super::Launcher;
use gpui::{Context, Div, Focusable, KeyDownEvent, ScrollStrategy, Window, prelude::*};
use gpui_component::input::{Escape, IndentInline, MoveDown, MoveUp, OutdentInline};

impl Launcher {
    fn navigate(&mut self, up: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.command_editor().read(cx).is_composing() {
            return;
        }
        if !self.show_commands() {
            self.recall(up, window, cx);
            return;
        }
        let choices = self.choices_mut();
        choices.suggestions.navigate(up);
        if let Some(index) = choices.suggestions.selected() {
            choices
                .scroll
                .scroll_to_item(index, ScrollStrategy::Nearest);
        }
        cx.stop_propagation();
        cx.notify();
    }

    pub(in crate::launch) fn bindings(&self, card: Div, cx: &Context<Self>) -> Div {
        if self.menu.is_some() || (self.readonly() && !self.writing_follow_up()) {
            return card;
        }
        card.capture_action(
            cx.listener(|this, _: &MoveUp, window, cx| this.navigate(true, window, cx)),
        )
        .capture_action(
            cx.listener(|this, _: &MoveDown, window, cx| this.navigate(false, window, cx)),
        )
        .capture_action(cx.listener(|this, _: &Escape, _, cx| {
            if this.command_editor().read(cx).is_composing() {
                return;
            }
            if this.show_commands() {
                this.dismiss_commands(cx);
            } else if this.writing_follow_up() && this.draft.next.goal {
                this.toggle_next_goal(cx);
            } else if !this.following_active() && this.draft.goal {
                this.toggle_goal(cx);
            } else {
                return;
            }
            cx.stop_propagation();
        }))
        .capture_action(cx.listener(|this, _: &IndentInline, window, cx| {
            if this.command_editor().read(cx).is_composing() {
                return;
            }
            if !this.accept_command(window, cx) {
                window.focus_next(cx);
            }
            cx.stop_propagation();
        }))
        .capture_action(cx.listener(|this, _: &OutdentInline, window, cx| {
            if this.command_editor().read(cx).is_composing() {
                return;
            }
            if !this.show_commands() {
                window.focus_prev(cx);
            }
            cx.stop_propagation();
        }))
        .capture_key_down(cx.listener(|this, event: &KeyDownEvent, window, cx| {
            if event.keystroke.key == "enter"
                && event.keystroke.modifiers.alt
                && this.command_editor().focus_handle(cx).is_focused(window)
                && !this.command_editor().read(cx).is_composing()
            {
                this.insert("\n".into(), window, cx);
                cx.stop_propagation();
                window.prevent_default();
            }
        }))
    }
}
