use super::{InputState, Position, Source, parse_position};
use desktop_ui::alert;
use gpui::{AnyWindowHandle, App, Context, Entity, Window, prelude::*, px};
use gpui_component::{
    WindowExt,
    dialog::{DialogEntrance, DialogId},
};

pub(super) struct Prompt {
    id: DialogId,
    window: AnyWindowHandle,
    revision: u64,
}

impl Source {
    pub(super) fn prompt_line(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.pane_visibility() == Some(false) || !self.can_open_find(window, cx) {
            return;
        }
        self.interrupt_find(window, cx);
        let source = cx.weak_entity();
        let input = self.line.clone();
        let id = window.open_dialog(cx, move |dialog, window, cx| {
            let confirm = source.clone();
            let close = source.clone();
            let cancel = source.clone();
            let go = source.clone();
            let body = alert::input("Go to Line", "Line number", &input, window, cx).child(
                alert::actions()
                    .child(
                        alert::button("cancel-jump", "Cancel", alert::Action::Cancel, cx).on_click(
                            move |_, window, cx| {
                                let _ =
                                    cancel.update(cx, |source, cx| source.cancel_line(window, cx));
                            },
                        ),
                    )
                    .child(
                        alert::button("jump", "Go", alert::Action::Default, cx).on_click(
                            move |_, window, cx| {
                                let _ = go.update(cx, |source, cx| source.go(window, cx));
                            },
                        ),
                    ),
            );
            alert::surface(dialog, cx)
                .centered()
                .entrance(DialogEntrance::None)
                .close_button(false)
                .w(px(alert::WIDTH))
                .h(px(alert::INPUT_HEIGHT))
                .p_0()
                .border_0()
                .on_ok(move |_, window, cx| {
                    let _ = confirm.update(cx, |source, cx| source.go(window, cx));
                    false
                })
                .on_close(move |_, _, cx| {
                    let _ = close.update(cx, |source, cx| {
                        source.line_dialog = None;
                        source.cancel_find_navigation();
                        cx.notify();
                    });
                })
                .child(body)
        });
        self.line_dialog = Some(Prompt {
            id,
            window: window.window_handle(),
            revision: self.document.read(cx).content.revision,
        });
        focus_input(&self.line, window, cx);
        cx.notify();
    }

    pub(super) fn retire_line(&mut self, cx: &mut App) {
        let Some(prompt) = self.line_dialog.take() else {
            return;
        };
        self.cancel_find_navigation();
        cx.defer(move |cx| {
            let _ = prompt
                .window
                .update(cx, |_, win, cx| win.close_dialog_by_id(prompt.id, cx));
        });
    }

    fn cancel_line(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(prompt) = self.line_dialog.take() else {
            return;
        };
        window.close_dialog_by_id(prompt.id, cx);
        self.resume_focus(window, cx);
        cx.notify();
    }

    pub(super) fn go(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.line.read(cx).is_composing() {
            return;
        }
        let Some(prompt) = self.line_dialog.take() else {
            return;
        };
        window.close_dialog_by_id(prompt.id, cx);
        if !self.can_find(cx)
            || !self.current_page(cx)
            || self.pane_visibility() == Some(false)
            || self.document.read(cx).content.revision != prompt.revision
        {
            self.cancel_find_navigation();
            cx.notify();
            return;
        }
        let pos = line_position(&self.line.read(cx).value());
        self.jump(pos, cx);
        self.focus(window, cx);
    }
}

fn focus_input(input: &Entity<InputState>, window: &mut Window, cx: &mut App) {
    input.update(cx, |state, cx| {
        state.focus(window, cx);
        state.select_all(window, cx);
    });
}

fn line_position(value: &str) -> Position {
    if value.contains(':') {
        return parse_position(value).unwrap_or_default();
    }
    let line = value.parse::<i64>().unwrap_or(1).max(1) - 1;
    Position::new(u32::try_from(line).unwrap_or(u32::MAX), 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jump_uses_the_first_line_for_invalid_input_and_accepts_optional_columns() {
        for input in [
            "",
            "a",
            " 4 ",
            "-2",
            "0",
            "5:0",
            "1:2:3",
            "9223372036854775808",
        ] {
            assert_eq!(line_position(input), Position::new(0, 0));
        }
        assert_eq!(line_position("+3"), Position::new(2, 0));
        assert_eq!(line_position("25:7"), Position::new(24, 6));
        assert_eq!(line_position("9999999999"), Position::new(u32::MAX, 0));
    }
}
