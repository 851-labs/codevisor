use crate::ChatPane;
use gpui::{
    App, Bounds, ClipboardItem, Context, Div, ElementInputHandler, EntityInputHandler, Focusable,
    KeyDownEvent, Modifiers, Pixels, Point, TextInputConfiguration, UTF16Selection, Window, canvas,
    div, prelude::*,
};
use gpui_component::{WindowExt, input::Paste};
use std::ops::Range;

pub(super) fn transcript_surface(cx: &Context<ChatPane>) -> Div {
    div()
        .capture_key_down(cx.listener(ChatPane::question_from_transcript))
        .on_action(cx.listener(|pane, _: &Paste, window, cx| {
            pane.paste_from_transcript(window, cx);
        }))
        .on_key_down(cx.listener(|pane, event: &KeyDownEvent, window, cx| {
            if !window.default_prevented() && is_paste(event, cx.platform_info().is_mac()) {
                pane.paste_from_transcript(window, cx);
            }
        }))
}

pub(super) fn transcript_input(cx: &Context<ChatPane>) -> impl IntoElement + use<> {
    let chat = cx.entity();
    canvas(
        |_, _, _| (),
        move |bounds, _, window, cx| {
            let Some(focus) = window.focused(cx) else {
                return;
            };
            if !chat.read(cx).allows_transcript_input(window, cx) || modal_open(window, cx) {
                return;
            }
            let bounds = chat
                .read(cx)
                .editor
                .read(cx)
                .text_bounds()
                .unwrap_or(bounds);
            window.handle_input(&focus, ElementInputHandler::new(bounds, chat), cx);
        },
    )
    .absolute()
    .inset_0()
}

fn modal_open(window: &mut Window, cx: &mut App) -> bool {
    window.has_active_dialog(cx) || window.has_active_sheet(cx)
}

fn is_paste(event: &KeyDownEvent, mac: bool) -> bool {
    if event.prefer_character_input {
        return false;
    }
    let key = &event.keystroke;
    match key.key.as_str() {
        "v" if mac => key.modifiers == Modifiers::command(),
        "v" => key.modifiers == Modifiers::control(),
        "insert" if !mac => key.modifiers == Modifiers::shift(),
        _ => false,
    }
}

fn starts_typing(text: &str, modifiers: Modifiers, mac: bool) -> bool {
    let alt_gr = !mac && modifiers.alt && modifiers.control;
    !modifiers.platform
        && !modifiers.function
        && (!modifiers.control || alt_gr)
        && !text.trim().is_empty()
        && !text.chars().any(char::is_control)
}

impl ChatPane {
    fn editor_active(&self, window: &Window, cx: &App) -> bool {
        self.editor.focus_handle(cx).is_focused(window)
            && !self.composer_readonly(cx)
            && self.editor.read(cx).is_editable()
    }

    fn question_from_transcript(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(draft) = &self.question else {
            return;
        };
        if !draft.transcript_shortcuts()
            || window.default_prevented()
            || !self.question_focus.is_rendered(window)
            || self.composing_answer(cx)
            || !self.can_receive_input(window, cx)
            || modal_open(window, cx)
        {
            return;
        }
        self.apply_question_key(event, window, cx);
    }

    fn can_receive_input(&self, window: &Window, cx: &App) -> bool {
        let editor = self.editor.read(cx);
        !editor.focus_handle(cx).is_focused(window)
            && !self.composer_readonly(cx)
            && editor.is_editable()
            && !editor.is_composing()
            && self.setup.is_none()
            && self.plugin.is_none()
            && self.menu.picker.is_none()
            && !self.menu.visible()
            && !self.loading_commands()
            && !cx.has_active_drag()
            && self.transcript.read(cx).allows_chat_input(
                self.question.as_ref().map(|draft| &draft.request),
                window,
                cx,
            )
    }

    fn allows_transcript_input(&self, window: &Window, cx: &App) -> bool {
        self.question.is_none() && self.can_receive_input(window, cx)
    }

    fn focus_from_transcript(&self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        let target = self.editor.focus_handle(cx);
        if !target.is_rendered(window)
            || !self.allows_transcript_input(window, cx)
            || modal_open(window, cx)
        {
            return false;
        }
        target.focus(window, cx);
        target.is_focused(window)
    }

    fn paste_from_transcript(&self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.focus_from_transcript(window, cx) {
            cx.propagate();
            return;
        }
        window.dispatch_action(Box::new(Paste), cx);
        window.prevent_default();
        cx.stop_propagation();
    }

    fn focus_for_text(&self, text: &str, window: &mut Window, cx: &mut Context<Self>) -> bool {
        self.editor_active(window, cx)
            || (starts_typing(text, window.modifiers(), cx.platform_info().is_mac())
                && self.focus_from_transcript(window, cx))
    }
}

impl EntityInputHandler for ChatPane {
    fn accepts_text_input(&self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        self.editor_active(window, cx) || self.allows_transcript_input(window, cx)
    }

    fn replace_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.focus_for_text(text, window, cx) {
            self.editor.update(cx, |editor, cx| {
                editor.replace_text_in_range(range, text, window, cx)
            });
        }
    }

    fn replace_and_mark_text_in_range(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        selected: Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.focus_for_text(text, window, cx) {
            self.editor.update(cx, |editor, cx| {
                editor.replace_and_mark_text_in_range(range, text, selected, window, cx)
            });
        }
    }

    fn unmark_text(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.editor.focus_handle(cx).is_focused(window) {
            self.editor
                .update(cx, |editor, cx| editor.unmark_text(window, cx));
        }
    }

    fn paste(&mut self, item: ClipboardItem, window: &mut Window, cx: &mut Context<Self>) {
        if (self.editor_active(window, cx) || self.focus_from_transcript(window, cx))
            && !self.paste_item(&item, window, cx)
        {
            self.editor.update(cx, |editor, cx| {
                EntityInputHandler::paste(editor, item, window, cx)
            });
        }
    }

    fn text_for_range(
        &mut self,
        range: Range<usize>,
        adjusted: &mut Option<Range<usize>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<String> {
        self.editor.update(cx, |editor, cx| {
            editor.text_for_range(range, adjusted, window, cx)
        })
    }

    fn selected_text_range(
        &mut self,
        ignore_disabled: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        self.editor.update(cx, |editor, cx| {
            editor.selected_text_range(ignore_disabled, window, cx)
        })
    }

    fn set_selected_text_range(
        &mut self,
        range: Range<usize>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.editor_active(window, cx) {
            self.editor.update(cx, |editor, cx| {
                editor.set_selected_text_range(range, window, cx)
            });
        }
    }

    fn text_length_utf16(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Option<usize> {
        self.editor
            .update(cx, |editor, cx| editor.text_length_utf16(window, cx))
    }

    fn marked_text_range(
        &self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Range<usize>> {
        self.editor
            .update(cx, |editor, cx| editor.marked_text_range(window, cx))
    }

    fn bounds_for_range(
        &mut self,
        range: Range<usize>,
        bounds: Bounds<Pixels>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        self.editor.update(cx, |editor, cx| {
            editor.bounds_for_range(range, bounds, window, cx)
        })
    }

    fn character_index_for_point(
        &mut self,
        point: Point<Pixels>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Option<usize> {
        self.editor.update(cx, |editor, cx| {
            editor.character_index_for_point(point, window, cx)
        })
    }

    fn text_input_configuration(
        &mut self,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) -> TextInputConfiguration {
        self.editor.read(cx).text_input_configuration()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::Keystroke;

    #[test]
    fn native_text_can_start_a_draft_without_claiming_navigation_or_shortcuts() {
        for text in ["A", "é", "かな", "👩‍💻"] {
            assert!(starts_typing(text, Modifiers::shift(), true));
        }
        for text in ["", " ", "\u{00a0}", "\t", "\r", "\n", "\u{1b}", "\u{7f}"] {
            assert!(!starts_typing(text, Modifiers::none(), false));
        }
        for modifier in [
            Modifiers::command(),
            Modifiers::control(),
            Modifiers::function(),
        ] {
            assert!(!starts_typing("f", modifier, true));
            assert!(!starts_typing("f", modifier, false));
        }
        assert!(starts_typing("ß", Modifiers::alt(), true));
        let alt_gr = Modifiers {
            control: true,
            ..Modifiers::alt()
        };
        assert!(starts_typing("@", alt_gr, false));
        assert!(!starts_typing("@", alt_gr, true));
    }

    #[test]
    fn transcript_paste_matches_the_platform_and_respects_character_input() {
        for (key, mac, other) in [
            ("cmd-v", true, false),
            ("ctrl-v", false, true),
            ("shift-insert", false, true),
            ("ctrl-insert", false, false),
            ("cmd-shift-v", false, false),
            ("ctrl-alt-v", false, false),
            ("cmd-c", false, false),
            ("ctrl-l", false, false),
            ("v", false, false),
        ] {
            let mut event = KeyDownEvent {
                keystroke: Keystroke::parse(key).unwrap(),
                is_held: false,
                prefer_character_input: false,
            };
            assert_eq!(is_paste(&event, true), mac, "{key}");
            assert_eq!(is_paste(&event, false), other, "{key}");
            event.prefer_character_input = true;
            assert!(!is_paste(&event, true));
            assert!(!is_paste(&event, false));
        }
    }
}
