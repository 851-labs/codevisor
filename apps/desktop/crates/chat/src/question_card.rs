use desktop_ui::{column, icon, row};
use gpui::{Anchor, AnyElement, Context, Div, FontWeight, Role, Window, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    input::{Escape, Input, Textarea},
    label::Label,
    popover::Popover,
};
use gpui_kit_assets::IconName;

use crate::{
    ChatPane,
    controls::{self, tool},
    question::{Draft, Request, option_title},
    submission::Busy,
};

impl ChatPane {
    pub(crate) fn inline_question(
        &self,
        request: &Request,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        if !self.writable_session(cx) || &self.question.as_ref()?.request != request {
            return None;
        }
        if request.setup().is_some() {
            return self.setup_card(cx);
        }
        Some(self.question_card(window, cx).into_any_element())
    }

    pub(crate) fn question_card(
        &self,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let draft = self.question.as_ref().expect("active question");
        let spec = draft.current();
        let resolving = self.busy == Some(Busy::Answer);
        let inline = draft.request.inline();
        let muted = cx.theme().muted_foreground;
        let options = column()
            .gap(px(2.))
            .min_h_0()
            .when(inline && self.reveal_option.get(), |s| {
                let reveal = self.reveal_option.clone();
                let index = draft.highlight;
                s.on_children_prepainted(move |rows, window, _| {
                    if reveal.replace(false)
                        && let Some(bounds) = rows.get(index)
                    {
                        window.request_autoscroll(*bounds);
                    }
                })
            })
            .id("question-options")
            .when(!inline, |s| {
                s.max_h(px(224.))
                    .overflow_y_scroll()
                    .track_scroll(&self.option_scroll)
            })
            .children((0..spec.count()).map(|i| self.option_row(draft, i, window, cx)));

        let surface = if inline {
            column().w_full().min_w_0()
        } else {
            controls::surface(cx).p(px(12.))
        };
        surface
            .id("question")
            .aria_label("Agent question")
            .relative()
            .gap(px(10.))
            .text_size(px(13.))
            .line_height(px(17.))
            .when(!inline, |s| s.max_h(px(390.)).overflow_y_scroll())
            .track_focus(&self.question_focus)
            .on_key_down(cx.listener(Self::answer_key))
            .capture_action(cx.listener(|this, _: &Escape, w, cx| {
                if !this.composing_answer(cx) {
                    this.escape_question(w, cx);
                    cx.stop_propagation();
                }
            }))
            .when(draft.page == 0 && !draft.request.message.is_empty(), |s| {
                s.child(
                    div()
                        .flex_none()
                        .text_color(muted)
                        .child(Label::new(draft.request.message.clone()).selectable(true)),
                )
            })
            .child(self.question_header(draft, cx).flex_none())
            .child(options.flex_none())
            .when(draft.feedback() && !draft.other(), |s| {
                s.child(
                    div()
                        .px(px(10.))
                        .py(px(4.))
                        .rounded(px(8.))
                        .bg(muted.opacity(0.1))
                        .child(self.answer_input(spec.is_secret)),
                )
            })
            .child(self.question_footer(draft, cx))
            .when(resolving, |s| {
                let mask = row()
                    .absolute()
                    .inset_0()
                    .occlude()
                    .justify_center()
                    .gap(px(8.));
                s.child(if inline {
                    mask
                } else {
                    mask.rounded(px(25.))
                        .bg(cx.theme().background.opacity(0.72))
                        .text_color(muted)
                        .font_weight(FontWeight::MEDIUM)
                        .child(controls::spinner())
                        .child("Submitting response…")
                })
            })
    }

    fn question_header(&self, draft: &Draft, cx: &Context<Self>) -> Div {
        let title = Label::new(draft.current().question.clone()).selectable(true);
        if draft.request.inline() {
            return column()
                .gap(px(4.))
                .child(
                    div()
                        .text_size(px(11.))
                        .line_height(px(14.))
                        .font_weight(FontWeight::MEDIUM)
                        .text_color(cx.theme().muted_foreground)
                        .child(draft.request.caption(draft.page)),
                )
                .child(div().font_weight(FontWeight::SEMIBOLD).child(title));
        }
        row()
            .gap(px(8.))
            .items_start()
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .font_weight(FontWeight::MEDIUM)
                    .child(title),
            )
            .child(
                tool(
                    "dismiss",
                    IconName::X,
                    "Dismiss without answering (Esc)",
                    cx,
                )
                .size(px(20.))
                .on_click(cx.listener(|this, _, w, cx| this.respond(None, w, cx))),
            )
    }

    fn question_footer(&self, draft: &Draft, cx: &Context<Self>) -> Div {
        let submit = draft.submittable() && self.busy.is_none();
        let help = if submit {
            "Submit answers (↩)"
        } else {
            "Choose an answer first"
        };
        row()
            .flex_none()
            .gap(px(4.))
            .justify_end()
            .when(draft.current().back_option_label.is_some(), |s| {
                s.child(
                    tool("answer-back", IconName::ArrowLeft, "Back", cx)
                        .on_click(cx.listener(|this, _, w, cx| this.back(w, cx))),
                )
            })
            .when(draft.page > 0, |s| {
                s.child(
                    tool(
                        "answer-prev",
                        IconName::ArrowLeft,
                        "Previous question (←)",
                        cx,
                    )
                    .on_click(cx.listener(|this, _, w, cx| this.page(false, w, cx))),
                )
            })
            .when(!draft.last(), |s| {
                s.child(
                    tool("answer-next", IconName::ArrowRight, "Next question (→)", cx)
                        .on_click(cx.listener(|this, _, w, cx| this.page(true, w, cx))),
                )
            })
            .when(draft.last(), |s| {
                s.child(
                    controls::submit("answer-send", IconName::ArrowUp, help, submit, cx)
                        .aria_label("Submit answers")
                        .when(submit, |s| {
                            s.on_click(cx.listener(|this, _, w, cx| this.next_answer(w, cx)))
                        }),
                )
            })
    }

    fn answer_input(&self, secret: bool) -> AnyElement {
        let resolving = self.busy == Some(Busy::Answer);
        if secret {
            Input::new(&self.secret)
                .small()
                .appearance(false)
                .aria_label("Your answer")
                .readonly(resolving)
                .into_any_element()
        } else {
            Textarea::new(&self.answer)
                .small()
                .appearance(false)
                .aria_label("Your answer")
                .text_size(px(13.))
                .line_height(px(17.))
                .min_h(px(24.))
                .max_h(px(120.))
                .readonly(resolving)
                .into_any_element()
        }
    }

    fn option_row(
        &self,
        draft: &Draft,
        index: usize,
        window: &Window,
        cx: &Context<Self>,
    ) -> AnyElement {
        let spec = draft.current();
        let theme = cx.theme();
        let selected = draft.selected(index);
        let highlighted = self.question_focus.is_focused(window) && index == draft.highlight;
        let choose = cx.listener(move |this, _, w, cx| this.toggle(index, w, cx));
        if draft.other() && index == spec.options.len() {
            return row()
                .id("other-answer")
                .flex_none()
                .items_start()
                .gap(px(10.))
                .px(px(10.))
                .py(px(1.))
                .rounded(px(6.))
                .bg(theme.foreground.opacity(0.08))
                .border_1()
                .border_color(theme.primary.opacity(0.6))
                .child(
                    div()
                        .id("deselect-other")
                        .cursor_pointer()
                        .role(Role::Button)
                        .aria_label("Other")
                        .aria_selected(true)
                        .pt(px(7.))
                        .text_color(theme.primary)
                        .child(icon(IconName::CircleCheck, 13.))
                        .on_click(move |event, window, cx| {
                            choose(event, window, cx);
                            cx.stop_propagation();
                        }),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .child(self.answer_input(spec.is_secret)),
                )
                .on_click(cx.listener(|this, _, w, cx| {
                    if !this.answering(w, cx) {
                        this.update_answer(true, w, cx);
                    }
                }))
                .into_any_element();
        }

        let label = spec.label(index);
        let (title, recommended) = option_title(label);
        let info = spec
            .options
            .get(index)
            .map(|o| o.description.as_str())
            .filter(|s| !s.is_empty());
        let symbol = if selected {
            IconName::CircleCheck
        } else {
            IconName::Circle
        };
        let content = row()
            .id(("answer", index))
            .role(Role::Button)
            .aria_label(label.to_owned())
            .aria_selected(selected)
            .cursor_pointer()
            .flex_1()
            .min_w_0()
            .gap(px(10.))
            .py(px(6.))
            .pl(px(10.))
            .pr(px(if info.is_some() { 4. } else { 10. }))
            .child(
                div()
                    .flex_none()
                    .when(!highlighted, |s| {
                        s.text_color(if selected {
                            theme.primary
                        } else {
                            theme.muted_foreground
                        })
                    })
                    .child(icon(symbol, 13.)),
            )
            .child(div().min_w_0().font_weight(FontWeight::MEDIUM).child(title))
            .when(recommended, |s| {
                s.child(
                    div()
                        .text_size(px(11.))
                        .font_weight(FontWeight::MEDIUM)
                        .opacity(0.75)
                        .child("Recommended"),
                )
            })
            .on_click(choose);
        row()
            .w_full()
            .flex_none()
            .rounded(px(6.))
            .when(highlighted, |s| {
                s.bg(theme.primary).text_color(theme.primary_foreground)
            })
            .when(!highlighted && selected, |s| {
                s.bg(theme.foreground.opacity(0.14))
            })
            .child(content)
            .when_some(info, |s, info| {
                let open = draft.info == Some(index);
                let trigger = Button::new(("answer-info", index))
                    .ghost()
                    .xsmall()
                    .icon(icon(IconName::Info, 13.))
                    .accessibility_label(format!("About {label}"))
                    .tooltip(info.to_owned());
                s.child(
                    div().pr(px(6.)).child(
                        Popover::new(("answer-description", index))
                            .trigger(trigger)
                            .open(open)
                            .anchor(Anchor::BottomCenter)
                            .arrow(true)
                            .p(px(12.))
                            .w(px(300.))
                            .max_w(px(320.))
                            .text_size(px(13.))
                            .child(info.to_owned())
                            .on_open_change(cx.listener(move |this, shown: &bool, w, cx| {
                                if let Some(draft) = &mut this.question {
                                    if *shown {
                                        this.advance = None;
                                        draft.info = Some(index);
                                    } else if draft.info == Some(index) {
                                        draft.info = None;
                                        this.question_focus.focus(w, cx);
                                    }
                                    cx.notify();
                                }
                            })),
                    ),
                )
            })
            .into_any_element()
    }
}
