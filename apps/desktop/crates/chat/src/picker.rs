use desktop_ui::row;
use gpui::{
    App, Context, Div, Entity, Focusable, FontWeight, KeyDownEvent, Window, div, prelude::*, px,
    relative,
};
use gpui_component::{
    ActiveTheme,
    input::{Escape, IndentInline, MoveDown, MoveUp, OutdentInline, TextareaState},
};
use std::rc::Rc;

use crate::{
    ChatPane, controls,
    menu::Kind,
    navigation::{Move, Navigation},
    slash::Item,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Shortcut {
    Escape,
    Tab,
    ShiftTab,
}

fn editor_shortcuts(
    base: Div,
    editor: &Entity<TextareaState>,
    handle: impl Fn(&Shortcut, &mut Window, &mut App) + 'static,
) -> Div {
    let editor = editor.clone();
    let dispatch = Rc::new(move |key, window: &mut Window, cx: &mut App| {
        if !editor.read(cx).is_composing() {
            handle(&key, window, cx);
        }
    });
    let escape = dispatch.clone();
    let tab = dispatch.clone();
    base.capture_action(move |_: &Escape, w, cx| escape(Shortcut::Escape, w, cx))
        .capture_action(move |_: &IndentInline, w, cx| tab(Shortcut::Tab, w, cx))
        .capture_action(move |_: &OutdentInline, w, cx| dispatch(Shortcut::ShiftTab, w, cx))
}

impl ChatPane {
    pub(crate) fn bindings(&self, base: Div, cx: &mut Context<Self>) -> Div {
        if self.menu.picker.is_some() || self.menu.kind == Some(Kind::Attach) {
            return base;
        }
        editor_shortcuts(base, &self.editor, cx.listener(Self::shortcut))
            .capture_action(cx.listener(|this, _: &MoveUp, w, cx| this.move_selection(true, w, cx)))
            .capture_action(
                cx.listener(|this, _: &MoveDown, w, cx| this.move_selection(false, w, cx)),
            )
            .capture_key_down(cx.listener(|this, event: &KeyDownEvent, w, cx| {
                if event.keystroke.key == "enter"
                    && event.keystroke.modifiers.alt
                    && this.editor.focus_handle(cx).is_focused(w)
                    && !this.editor.read(cx).is_composing()
                {
                    this.insert("\n".into(), w, cx);
                    cx.stop_propagation();
                    w.prevent_default();
                }
            }))
    }

    fn shortcut(&mut self, key: &Shortcut, window: &mut Window, cx: &mut Context<Self>) {
        match key {
            Shortcut::Escape if self.menu.visible() || self.loading_commands() => {
                self.close_menu(window, cx);
            }
            Shortcut::Escape if self.draft.goal() || self.draft.queue_id().is_some() => {
                self.cancel_edit(window, cx);
            }
            Shortcut::Escape => return,
            Shortcut::Tab => {
                if !self.loading_commands()
                    && !self.accept_selected(window, cx)
                    && !self.menu.visible()
                {
                    window.focus_next(cx);
                }
            }
            Shortcut::ShiftTab => {
                if !self.menu.visible() && !self.loading_commands() {
                    window.focus_prev(cx);
                }
            }
        }
        cx.stop_propagation();
    }

    fn navigate_menu(&mut self, movement: Move) {
        self.menu
            .cursor
            .navigate(Navigation::Inline, self.menu.rows.len(), movement);
        if let Some(index) = self.menu.cursor.index {
            self.menu
                .scroll
                .scroll_to_item(index, gpui::ScrollStrategy::Nearest);
        }
    }

    fn move_selection(&mut self, older: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.editor.read(cx).is_composing() {
            return;
        }
        if self.recall_task.is_some() && older {
            cx.stop_propagation();
            return;
        }
        self.recall_task = None;
        if self.menu.visible() || self.loading_commands() {
            self.navigate_menu(if older { Move::Up } else { Move::Down });
            cx.stop_propagation();
            cx.notify();
            return;
        }
        if !self.files.is_empty()
            || self.draft.revising()
            || !self.editor.focus_handle(cx).is_focused(window)
        {
            return;
        }
        let editor = self.editor.read(cx);
        if !editor.selected_range().is_empty() {
            return;
        }
        let display = editor.display_map();
        let row = display.offset_to_display_row(editor.cursor(), false);
        if (older && row != 0) || (!older && row + 1 < display.display_row_count()) {
            return;
        }
        let current = crate::quotes::prompt(editor);
        if let Some(prompt) = self.history.step(&current, older).map(str::to_owned) {
            self.recall_prompt(prompt, older, window, cx);
            cx.stop_propagation();
        } else if older && let Some(before) = self.history.before(&current) {
            let path = format!(
                "{}/transcript?before={}",
                self.api.path,
                desktop_core::segment(before)
            );
            let client = self.api.client.clone();
            let cursor = editor.cursor();
            self.recall_task = Some(desktop_ui::run_in(
                window,
                cx,
                async move { client.get::<crate::session::HistoryPage>(&path).await },
                move |this, result, window, cx| {
                    this.recall_task = None;
                    match result {
                        Ok(page) => {
                            this.history.prepend(page);
                            let editor = this.editor.read(cx);
                            if this.files.is_empty()
                                && !this.draft.revising()
                                && !this.menu.visible()
                                && !this.loading_commands()
                                && this.editor.focus_handle(cx).is_focused(window)
                                && !editor.is_composing()
                                && editor.selected_range().is_empty()
                                && editor.cursor() == cursor
                                && crate::quotes::prompt(editor) == current
                                && let Some(prompt) =
                                    this.history.step(&current, true).map(str::to_owned)
                            {
                                this.recall_prompt(prompt, true, window, cx);
                            }
                        }
                        Err(err) => this.error = Some(err.to_string()),
                    }
                },
            ));
            cx.stop_propagation();
        }
    }

    pub(crate) fn popup(&self, cx: &mut Context<Self>) -> Div {
        let len = self.menu.rows.len();
        let list = if len == 0 || self.loading_commands() {
            let hint = if self.capabilities.is_some() || self.detail.is_none() {
                "Connecting to harness…"
            } else {
                "Loading skills…"
            };
            div()
                .p(px(8.))
                .text_color(cx.theme().muted_foreground)
                .child(hint)
                .into_any_element()
        } else {
            gpui::uniform_list(
                "chat-choices",
                len,
                cx.processor(|this, range: std::ops::Range<usize>, _, cx| {
                    range
                        .filter_map(|i| this.menu.rows.get(i).map(|entry| this.item(i, entry, cx)))
                        .collect()
                }),
            )
            .track_scroll(&self.menu.scroll)
            .w_full()
            .h(px((len as f32 * 30.).min(208.)))
            .into_any_element()
        };
        let card = controls::surface(cx)
            .id("chat-popup")
            .aria_label("Commands and skills")
            .p(px(6.))
            .shadow_md()
            .occlude()
            .child(list);
        div()
            .absolute()
            .bottom(relative(1.))
            .left_0()
            .right_0()
            .pb(px(8.))
            .child(card)
    }

    fn item(
        &self,
        index: usize,
        entry: &Item,
        cx: &mut Context<Self>,
    ) -> gpui::Stateful<gpui::Div> {
        let active = self.menu.cursor.index == Some(index);
        let theme = cx.theme();
        let secondary = if active {
            theme.primary_foreground.opacity(0.8)
        } else {
            theme.muted_foreground
        };
        let hover = theme.foreground.opacity(0.06);
        row()
            .id(("chat-choice", index))
            .role(gpui::Role::Button)
            .aria_label(
                [
                    entry.title.as_str(),
                    entry.description.as_str(),
                    entry.source,
                ]
                .into_iter()
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(", "),
            )
            .aria_selected(active)
            .w_full()
            .h(px(30.))
            .flex_none()
            .px(px(10.))
            .gap(px(10.))
            .cursor_pointer()
            .rounded(px(16.))
            .text_size(px(12.))
            .when(active, |s| {
                s.bg(theme.primary).text_color(theme.primary_foreground)
            })
            .when(!active, |s| s.hover(move |s| s.bg(hover)))
            .child(
                div()
                    .min_w_0()
                    .truncate()
                    .font_weight(FontWeight::MEDIUM)
                    .child(entry.title.clone()),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .truncate()
                    .text_color(secondary)
                    .child(entry.description.clone()),
            )
            .when(!entry.source.is_empty(), |s| {
                s.child(
                    div()
                        .max_w(relative(0.45))
                        .truncate()
                        .text_color(secondary)
                        .child(entry.source),
                )
            })
            .on_click(cx.listener(move |this, _, w, cx| this.choose(index, w, cx)))
    }
}

#[cfg(all(test, feature = "ui-frames"))]
mod tests {
    use super::*;
    use gpui::{EntityInputHandler, TestAppContext};

    struct Field {
        editor: Entity<TextareaState>,
        shortcuts: Vec<Shortcut>,
        passed: usize,
    }

    impl Render for Field {
        fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            let field = div()
                .track_focus(&self.editor.focus_handle(cx))
                .on_action(cx.listener(|field, _: &Escape, _, _| field.passed += 1))
                .on_action(cx.listener(|field, _: &IndentInline, _, _| field.passed += 1))
                .on_action(cx.listener(|field, _: &OutdentInline, _, _| field.passed += 1));
            editor_shortcuts(
                div().child(field),
                &self.editor,
                cx.listener(|field, key: &Shortcut, _, cx| {
                    field.shortcuts.push(*key);
                    cx.stop_propagation();
                }),
            )
        }
    }

    #[test]
    fn escape_and_both_tab_directions_pass_to_the_field_during_ime_composition() {
        let mut app = TestAppContext::single();
        app.update(gpui_component::init);
        let (view, cx) = app.add_window_view(|window, cx| Field {
            editor: crate::composer::new_editor(window, cx),
            shortcuts: Vec::new(),
            passed: 0,
        });
        let editor = view.read_with(cx, |field, _| field.editor.clone());
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            editor.focus_handle(cx).focus(window, cx);
            editor.update(cx, |field, cx| {
                field.replace_and_mark_text_in_range(None, "あ", None, window, cx);
                assert!(field.is_composing());
            });
        });
        cx.dispatch_action(Escape);
        cx.dispatch_action(IndentInline);
        cx.dispatch_action(OutdentInline);
        cx.update(|window, cx| {
            assert!(view.read(cx).shortcuts.is_empty());
            assert_eq!(view.read(cx).passed, 3);
            editor.update(cx, |field, cx| field.unmark_text(window, cx));
        });
        cx.dispatch_action(Escape);
        cx.dispatch_action(IndentInline);
        cx.dispatch_action(OutdentInline);
        cx.update(|_, cx| {
            assert_eq!(view.read(cx).passed, 3);
            assert_eq!(
                view.read(cx).shortcuts,
                [Shortcut::Escape, Shortcut::Tab, Shortcut::ShiftTab]
            );
        });
    }
}
