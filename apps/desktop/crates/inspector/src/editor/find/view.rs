mod controls;

use super::*;
use controls::{Count, accessory, field, option_button, text_button};
use desktop_ui::{ActionButton, Activate, column, material, muted, row};
use gpui_component::{
    Disableable, IconName,
    input::{Enter, IndentInline, OutdentInline},
};
use gpui_kit_assets::IconName as I;

const GAP: Pixels = px(8.);
const INSET: Pixels = px(10.);

#[derive(Clone, Copy)]
enum OptionButton {
    MatchCase,
    WholeWord,
    Replace,
}

impl Source {
    pub(in crate::editor) fn track_find_viewport(&mut self, body: Div, cx: &Context<Self>) -> Div {
        let target = self.match_to_follow(cx);
        let weak = cx.weak_entity();
        body.on_children_prepainted(move |_, window, cx| {
            if let Some(target) = &target {
                target.reveal(window, cx);
            }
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
        let editable = self.editable(cx);
        let tint = if cx.theme().is_dark() { 0.055 } else { 0.035 };
        let background = cx
            .theme()
            .background
            .blend(material::label(cx).opacity(tint));
        column()
            .w_full()
            .min_w_0()
            .flex_none()
            .gap(GAP)
            .p(INSET)
            .bg(background)
            .capture_action(cx.listener(Self::find_enter))
            .capture_action(cx.listener(|this, _: &IndentInline, w, cx| this.switch_field(w, cx)))
            .capture_action(cx.listener(|this, _: &OutdentInline, w, cx| this.switch_field(w, cx)))
            .child(self.query_row(search, editable, cx))
            .when(search.settings.replacing(editable), |bar| {
                bar.child(self.replacement_row(search, cx))
            })
            .when_some(search.error, |bar, error| bar.child(muted(error, cx)))
    }

    fn query_row(&self, search: &Find, editable: bool, cx: &Context<Self>) -> Div {
        let count = search.match_count(&self.editor.read(cx).selected_range());
        let options = search.query_options(self.can_step(cx), cx);
        let next = ActionButton::new(
            "find-next",
            cx.listener(|this, _, w, cx| this.find_step(false, w, cx)),
        )
        .tooltip("Next match (↩)");
        let close = ActionButton::new(
            "close-find",
            cx.listener(|this, _, w, cx| this.dismiss_find(&Escape, w, cx)),
        );

        controls::line()
            .when(editable, |line| line.child(search.disclosure(cx)))
            .child(field(&search.query, "Find in file", move |width, cx| {
                row()
                    .flex_none()
                    .children(count.map(|count| count.render(width, cx)))
                    .child(options)
            }))
            .child(controls::navigation(next, close, cx))
    }

    fn replacement_row(&self, search: &Find, cx: &Context<Self>) -> Div {
        let disabled = !self.has_matches(cx);
        let replace = ActionButton::new(
            "replace-one",
            cx.listener(|this, _, w, cx| this.replace_matches(false, w, cx)),
        );
        let all = ActionButton::new(
            "replace-every",
            cx.listener(|this, _, w, cx| this.replace_matches(true, w, cx)),
        )
        .disabled(disabled);

        controls::line()
            .child(field(
                &search.replacement,
                "Replace with",
                move |width, cx| controls::replace_all(all, width, cx),
            ))
            .child(
                text_button(replace, "Replace", px(73.), cx)
                    .disabled(disabled)
                    .when(disabled, |b| {
                        b.shadow_none().bg(material::label(cx).opacity(0.05))
                    }),
            )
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
            && let Some(search) = self
                .active_find(cx)
                .filter(|s| s.settings.replacing(self.editable(cx)))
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
            OptionButton::MatchCase => {
                search.settings.options.exact = !search.settings.options.exact
            }
            OptionButton::WholeWord => search.settings.options.word = !search.settings.options.word,
            OptionButton::Replace if editable => {
                search.settings.replace = !search.settings.replace;
                let field = if search.settings.replace {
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
    fn match_count(&self, selection: &Range<usize>) -> Option<Count> {
        let Some(hits) = &self.matches else {
            return self.running.as_ref().map(|_| Count::Searching);
        };
        let total = hits.len();
        Some(match hits.position(selection) {
            Some(index) => Count::Selected { index, total },
            None => Count::Matches(total),
        })
    }

    fn disclosure(&self, cx: &Context<Source>) -> Stateful<Div> {
        controls::disclosure(self.settings.replace, cx).on_activate(
            cx.listener(|this, _, win, cx| this.toggle_find(OptionButton::Replace, win, cx)),
        )
    }

    fn query_options(&self, can_step: bool, cx: &Context<Source>) -> Div {
        let toggle =
            |target| cx.listener(move |this, _, win, cx| this.toggle_find(target, win, cx));
        let previous = ActionButton::new(
            "find-previous",
            cx.listener(|this, _, w, cx| this.find_step(true, w, cx)),
        )
        .accessibility_label("Previous match")
        .tooltip("Previous match (⇧↩)")
        .disabled(!can_step)
        .child(desktop_ui::system_icon("chevron.up", I::ChevronUp, 13).points(10));
        row()
            .flex_none()
            .child(
                option_button("find-case", "Match case", self.settings.options.exact, cx)
                    .child(desktop_ui::icon(IconName::CaseSensitive, 14.))
                    .on_activate(toggle(OptionButton::MatchCase)),
            )
            .child(
                option_button("find-word", "Whole word", self.settings.options.word, cx)
                    .child(desktop_ui::icon(IconName::WholeWord, 14.))
                    .on_activate(toggle(OptionButton::WholeWord)),
            )
            .child(accessory(previous, cx).w(controls::ACCESSORY_SIZE))
    }
}
