use desktop_ui::{icon, row};
use gpui::{
    Context, Div, Focusable, FontWeight, KeyDownEvent, Window, div, prelude::*, px, relative,
};
use gpui_component::{
    ActiveTheme, Sizable,
    input::{Escape, IndentInline, Input, MoveDown, MoveUp, OutdentInline},
};
use gpui_kit_assets::IconName;

use crate::{
    ChatPane, controls,
    menu::{Entry, Kind, Selection},
    submission::Edit,
};

impl ChatPane {
    pub(crate) fn bindings(&self, base: Div, cx: &mut Context<Self>) -> Div {
        base.capture_action(cx.listener(|this, _: &MoveUp, w, cx| this.move_selection(true, w, cx)))
            .capture_action(
                cx.listener(|this, _: &MoveDown, w, cx| this.move_selection(false, w, cx)),
            )
            .capture_action(cx.listener(|this, _: &Escape, w, cx| {
                if this.menu.visible() {
                    this.close_menu(w, cx);
                } else if !matches!(this.edit, Edit::Compose) {
                    this.cancel_edit(w, cx);
                } else {
                    return;
                }
                cx.stop_propagation();
            }))
            .capture_action(cx.listener(|this, _: &IndentInline, w, cx| {
                if !this.accept_selected(w, cx) {
                    w.focus_next(cx);
                }
                cx.stop_propagation();
            }))
            .capture_action(cx.listener(|this, _: &OutdentInline, w, cx| {
                if !this.menu.visible() {
                    w.focus_prev(cx);
                }
                cx.stop_propagation();
            }))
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

    fn move_selection(&mut self, older: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.recall_task.is_some() && older {
            cx.stop_propagation();
            return;
        }
        self.recall_task = None;
        let count = self.menu.rows.len();
        if count != 0 {
            let step = if older { count - 1 } else { 1 };
            self.menu.highlight = (self.menu.highlight + step) % count;
            self.menu
                .scroll
                .scroll_to_item(self.menu.highlight, gpui::ScrollStrategy::Nearest);
            cx.stop_propagation();
            cx.notify();
            return;
        }
        if !self.files.is_empty()
            || matches!(self.edit, Edit::ReviseGoal(_))
            || !self.editor.focus_handle(cx).is_focused(window)
        {
            return;
        }
        let editor = self.editor.read(cx);
        if !editor.selected_range().is_empty() || editor.is_composing() {
            return;
        }
        let display = editor.display_map();
        let row = display.offset_to_display_row(editor.cursor(), false);
        if (older && row != 0) || (!older && row + 1 < display.display_row_count()) {
            return;
        }
        let current = crate::quotes::prompt(editor);
        if let Some(prompt) = self.history.step(&current, older).map(str::to_owned) {
            self.set_editor(prompt, older, window, cx);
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
                                && !this.menu.visible()
                                && this.editor.focus_handle(cx).is_focused(window)
                                && !editor.is_composing()
                                && editor.selected_range().is_empty()
                                && editor.cursor() == cursor
                                && crate::quotes::prompt(editor) == current
                                && let Some(prompt) =
                                    this.history.step(&current, true).map(str::to_owned)
                            {
                                this.set_editor(prompt, true, window, cx);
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
        let kind = self.menu.kind;
        let slash = kind == Some(Kind::Slash);
        let search = matches!(kind, Some(Kind::Models | Kind::Parameters));
        let len = self.menu.rows.len();
        let list = if len == 0 {
            let hint = if self.capabilities.is_some() || self.detail.is_none() {
                "Connecting to harness…"
            } else if slash {
                "Loading skills…"
            } else if kind == Some(Kind::Parameters) {
                "No matching parameters"
            } else {
                "No matching models"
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
            .p(px(6.))
            .shadow_md()
            .occlude()
            .when(!slash, |card| {
                card.rounded(px(13.))
                    .max_w(px(if search { 370. } else { 166. }))
            })
            .when(search, |card| {
                card.child(Input::new(&self.menu.search).small().appearance(false))
            })
            .child(list)
            .on_mouse_down_out(cx.listener(|this, _, _, cx| {
                this.menu.close();
                cx.notify();
            }));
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
        entry: &Entry,
        cx: &mut Context<Self>,
    ) -> gpui::Stateful<gpui::Div> {
        let active = self.menu.highlight == index;
        let theme = cx.theme();
        let secondary = if active {
            theme.primary_foreground.opacity(0.8)
        } else {
            theme.muted_foreground
        };
        let hover = theme.foreground.opacity(0.06);
        row()
            .id(("chat-choice", index))
            .w_full()
            .h(px(30.))
            .flex_none()
            .px(px(10.))
            .gap(px(10.))
            .cursor_pointer()
            .rounded(px(if self.menu.kind == Some(Kind::Slash) {
                16.
            } else {
                7.
            }))
            .text_size(px(12.))
            .when(active, |s| {
                s.bg(theme.primary).text_color(theme.primary_foreground)
            })
            .when(!active, |s| s.hover(move |s| s.bg(hover)))
            .when_some(
                match entry.action {
                    Selection::Attach(true) => Some(IconName::Image),
                    Selection::Attach(false) => Some(IconName::File),
                    _ => None,
                },
                |s, ic| s.child(icon(ic, 14.)),
            )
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
                        .child(entry.source.clone()),
                )
            })
            .when(entry.selected, |s| s.child(icon(IconName::Check, 13.)))
            .on_click(cx.listener(move |this, _, w, cx| this.choose(index, w, cx)))
    }
}
