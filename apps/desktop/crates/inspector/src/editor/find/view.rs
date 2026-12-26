use super::*;
use desktop_ui::{ActionButton, column, muted, row};
use gpui_component::{
    Disableable, IconName, Sizable,
    button::ButtonVariants,
    input::{Enter, IndentInline, Input, OutdentInline},
};
use gpui_kit_assets::IconName as I;

#[derive(Clone, Copy)]
enum OptionButton {
    MatchCase,
    WholeWord,
    Replace,
}

impl Source {
    pub(in crate::editor) fn track_find_viewport(&self, body: Div, cx: &Context<Self>) -> Div {
        let weak = cx.weak_entity();
        body.on_children_prepainted(move |_, window, cx| {
            let changed = weak
                .read_with(cx, |this, cx| {
                    this.active_find(cx).is_some_and(|search| {
                        search.marked_rows != this.editor.read(cx).visible_row_range()
                    })
                })
                .unwrap_or(false);
            if changed {
                let weak = weak.clone();
                window.on_next_frame(move |_, cx| {
                    let _ = weak.update(cx, |this, cx| {
                        if let Some(search) = &mut this.search {
                            search.paint(&this.editor, cx);
                        }
                    });
                });
            }
        })
    }

    pub(in crate::editor) fn find_bar(&self, search: &Find, cx: &Context<Self>) -> Div {
        let edit = self.editable(cx);
        let any = self.has_matches(cx);
        let count_width = if search.matches.as_ref().is_some_and(|hits| hits.len() > 999) {
            px(122.)
        } else {
            px(88.)
        };
        let pos = self.editor.read(cx).selected_range();
        let count = match &search.matches {
            Some(hits) if hits.len() == 0 => "No matches".to_owned(),
            Some(hits) => match hits.position(&pos) {
                Some(index) => format!("{index}/{}", hits.len()),
                None if hits.len() == 1 => "1 match".into(),
                None => format!("{} matches", hits.len()),
            },
            None if search.running.is_some() => "Searching…".to_owned(),
            None => String::new(),
        };
        let input = |state: &Entity<InputState>, title: &'static str| {
            div()
                .flex_1()
                .min_w(px(100.))
                .child(Input::new(state).small().aria_label(title))
        };
        let previous = ActionButton::new(
            "find-previous",
            cx.listener(|this, _, w, cx| this.find_step(true, w, cx)),
        )
        .icon(I::ChevronUp)
        .accessibility_label("Previous match")
        .tooltip("Previous match")
        .ghost()
        .compact()
        .disabled(!any);
        let next = ActionButton::new(
            "find-next",
            cx.listener(|this, _, w, cx| this.find_step(false, w, cx)),
        )
        .icon(I::ChevronDown)
        .accessibility_label("Next match")
        .tooltip("Next match")
        .ghost()
        .compact()
        .disabled(!any);
        let close = ActionButton::new(
            "close-find",
            cx.listener(|this, _, w, cx| this.dismiss_find(&Escape, w, cx)),
        )
        .icon(IconName::Close)
        .accessibility_label("Close Find")
        .tooltip("Close Find")
        .ghost()
        .compact();
        column()
            .w_full()
            .flex_shrink_0()
            .gap(px(4.))
            .py(px(5.))
            .px(px(8.))
            .border_b_1()
            .border_color(cx.theme().border)
            .capture_action(cx.listener(Self::find_enter))
            .capture_action(cx.listener(|this, _: &IndentInline, w, cx| this.switch_field(w, cx)))
            .capture_action(cx.listener(|this, _: &OutdentInline, w, cx| this.switch_field(w, cx)))
            .child(
                row()
                    .w_full()
                    .gap(px(4.))
                    .flex_wrap()
                    .child(input(&search.query, "Find in file"))
                    .child(
                        row()
                            .gap(px(2.))
                            .child(search.option(OptionButton::MatchCase, cx))
                            .child(search.option(OptionButton::WholeWord, cx))
                            .when(edit, |bar| {
                                bar.child(search.option(OptionButton::Replace, cx))
                            }),
                    )
                    .child(
                        row()
                            .gap(px(2.))
                            .child(
                                muted(count, cx)
                                    .w(count_width)
                                    .px(px(4.))
                                    .text_center()
                                    .text_size(px(11.)),
                            )
                            .child(previous)
                            .child(next)
                            .child(close),
                    ),
            )
            .when(edit && search.replace, |bar| {
                bar.child(
                    row()
                        .w_full()
                        .gap(px(4.))
                        .flex_wrap()
                        .child(input(&search.replacement, "Replace with"))
                        .child(
                            ActionButton::new(
                                "replace-one",
                                cx.listener(|this, _, w, cx| this.replace_matches(false, w, cx)),
                            )
                            .label("Replace")
                            .disabled(!any),
                        )
                        .child(
                            ActionButton::new(
                                "replace-every",
                                cx.listener(|this, _, w, cx| this.replace_matches(true, w, cx)),
                            )
                            .label("Replace All")
                            .disabled(!any),
                        ),
                )
            })
            .when_some(search.error, |bar, error| bar.child(muted(error, cx)))
    }

    fn find_enter(&mut self, key: &Enter, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_use_find(window, cx) {
            return;
        }
        if let Some(search) = self.active_find(cx) {
            if search.query.focus_handle(cx).is_focused(window) {
                self.find_step(key.shift, window, cx);
            } else if search.replacement.focus_handle(cx).is_focused(window) {
                self.replace_matches(false, window, cx);
            } else {
                return;
            }
            cx.stop_propagation();
        }
    }

    fn switch_field(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.can_use_find(window, cx)
            && self.editable(cx)
            && let Some(search) = self.active_find(cx).filter(|s| s.replace)
        {
            let query = search.query.focus_handle(cx);
            if query.is_focused(window) {
                search.replacement.focus_handle(cx).focus(window, cx);
            } else {
                query.focus(window, cx);
            }
            cx.stop_propagation();
        }
    }

    fn toggle_find(&mut self, target: OptionButton, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_use_find(window, cx) {
            return;
        }
        let editable = self.editable(cx);
        let Some(search) = &mut self.search else {
            return;
        };
        match target {
            OptionButton::MatchCase => search.options.exact = !search.options.exact,
            OptionButton::WholeWord => search.options.word = !search.options.word,
            OptionButton::Replace if editable => {
                search.replace = !search.replace;
                let field = if search.replace {
                    &search.replacement
                } else {
                    &search.query
                };
                field.focus_handle(cx).focus(window, cx);
            }
            OptionButton::Replace => return,
        }
        self.refresh_find(cx);
        cx.notify();
    }
}

impl Find {
    fn option(&self, target: OptionButton, cx: &Context<Source>) -> ActionButton {
        let (id, label, icon, enabled) = match target {
            OptionButton::MatchCase => (
                "find-case",
                "Match case",
                IconName::CaseSensitive,
                self.options.exact,
            ),
            OptionButton::WholeWord => (
                "find-word",
                "Whole word",
                IconName::WholeWord,
                self.options.word,
            ),
            OptionButton::Replace => (
                "find-replace",
                if self.replace {
                    "Hide Replace"
                } else {
                    "Show Replace"
                },
                IconName::Replace,
                self.replace,
            ),
        };
        let button = ActionButton::new(
            id,
            cx.listener(move |this, _, win, cx| this.toggle_find(target, win, cx)),
        )
        .icon(icon)
        .accessibility_label(label)
        .tooltip(label)
        .compact();
        if enabled {
            button.primary()
        } else {
            button.ghost()
        }
    }
}
