use desktop_ui::{column, icon, row};
use gpui::{Context, Focusable, FontWeight, KeyDownEvent, Window, div, prelude::*, px};
use gpui_component::{
    ActiveTheme, Sizable,
    input::{Escape, Input, InputEvent, Textarea},
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;
use std::time::Duration;

use crate::{
    ChatPane,
    action::Action,
    controls::{self, tool},
    question::{self, Answers, Draft, Request},
    submission::Busy,
};

impl ChatPane {
    pub(crate) fn answer_event(
        &mut self,
        event: &InputEvent,
        secret: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(draft) = &mut self.question else {
            return;
        };
        if draft.current().is_secret != secret || self.busy == Some(Busy::Answer) {
            return;
        }
        match event {
            InputEvent::Change => {
                let text = if secret {
                    self.secret.read(cx).value()
                } else {
                    self.answer.read(cx).value()
                };
                draft.set_text(text.to_string());
            }
            InputEvent::PressEnter { shift: false, .. } => self.next_answer(window, cx),
            _ => {}
        }
        cx.notify();
    }

    pub(crate) fn answering(&self, window: &Window, cx: &gpui::App) -> bool {
        self.answer.focus_handle(cx).is_focused(window)
            || self.secret.focus_handle(cx).is_focused(window)
    }

    pub(crate) fn sync_question(
        &mut self,
        request: Option<Request>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.question.as_ref().map(|q| &q.request) == request.as_ref() {
            return;
        }
        let focused = self.question_focus.contains_focused(window, cx)
            || self.editor.focus_handle(cx).is_focused(window);
        self.advance = None;
        self.question = request.map(Draft::new);
        self.secret
            .update(cx, |input, cx| input.set_value("", window, cx));
        self.answer
            .update(cx, |input, cx| input.set_value("", window, cx));
        if focused {
            self.focus(window, cx);
        }
    }

    fn update_answer(&self, focus: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(draft) = &self.question else {
            return;
        };
        let placeholder = if draft.feedback() {
            "What should change? (optional)"
        } else {
            "Type your answer"
        };
        let secret = draft.current().is_secret;
        self.secret.update(cx, |input, cx| {
            input.set_value(
                if secret { draft.text() } else { "" }.to_owned(),
                window,
                cx,
            );
        });
        self.answer.update(cx, |input, cx| {
            input.set_placeholder(placeholder, window, cx);
            input.set_value(
                if secret { "" } else { draft.text() }.to_owned(),
                window,
                cx,
            );
            let end = input.text().len();
            input.set_selected_range(end..end, cx);
        });
        if focus && (draft.other() || draft.feedback()) {
            let handle = if secret {
                self.secret.focus_handle(cx)
            } else {
                self.answer.focus_handle(cx)
            };
            handle.focus(window, cx);
        } else {
            self.question_focus.focus(window, cx);
        }
        cx.notify();
    }

    fn page(&mut self, forward: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy.is_some() {
            return;
        }
        self.advance = None;
        if let Some(draft) = &mut self.question {
            draft.navigate(forward);
        }
        self.update_answer(false, window, cx);
    }

    fn toggle(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy.is_some() {
            return;
        }
        let Some(draft) = &mut self.question else {
            return;
        };
        self.advance = None;
        if draft.choose(index, true) {
            self.advance = Some(cx.spawn_in(window, async move |weak, cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(250))
                    .await;
                let _ = weak.update_in(cx, |this, w, cx| this.page(true, w, cx));
            }));
        }
        self.update_answer(true, window, cx);
    }

    pub(crate) fn next_answer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(draft) = &self.question else {
            return;
        };
        if !draft.last() {
            self.page(true, window, cx);
        } else if let Some(answers) = draft.answers() {
            self.respond(Some(answers), window, cx);
        }
    }

    fn respond(&mut self, answers: Option<Answers>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(draft) = &self.question else {
            return;
        };
        let exit = if answers.as_ref().is_some_and(question::implement) {
            self.configuration
                .plan()
                .and_then(|(on, pick)| on.then_some(pick))
        } else {
            None
        };
        self.advance = None;
        let action = if draft.request.approval {
            Action::Plan {
                exit,
                follow_up: answers.as_ref().and_then(question::plan_prompt),
            }
        } else {
            Action::Answer {
                id: draft.request.question_id.clone(),
                answers,
                exit,
            }
        };
        self.execute(action, window, cx);
    }

    fn back(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(answer) = self.question.as_ref().and_then(Draft::back_answer) {
            self.respond(Some(answer), window, cx);
        } else {
            self.page(false, window, cx);
        }
    }

    fn escape_question(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.answering(window, cx) {
            self.question_focus.focus(window, cx);
        } else if self
            .question
            .as_ref()
            .is_some_and(|d| d.request.in_turn() && d.current().presentation.is_none())
        {
            self.focus_editor(window, cx);
        } else {
            self.respond(None, window, cx);
        }
        cx.notify();
    }

    fn answer_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if !self.question_focus.is_focused(window) || self.busy.is_some() {
            return;
        }
        let Some(draft) = &mut self.question else {
            return;
        };
        let key = &event.keystroke;
        if key.modifiers.platform || key.modifiers.control || key.modifiers.alt {
            return;
        }
        let count = draft.current().count();
        match key.key.as_str() {
            "escape" => self.escape_question(window, cx),
            "up" => draft.highlight = draft.highlight.saturating_sub(1),
            "down" => draft.highlight = (draft.highlight + 1).min(count.saturating_sub(1)),
            "left" => self.back(window, cx),
            "right" => self.page(true, window, cx),
            "space" => {
                let i = draft.highlight;
                self.toggle(i, window, cx);
            }
            "enter" => {
                if !draft.current().multi_select {
                    draft.choose(draft.highlight, false);
                }
                if draft.other() && draft.text().trim().is_empty() {
                    self.update_answer(true, window, cx);
                } else {
                    self.next_answer(window, cx);
                }
            }
            other => {
                if let Ok(i) = other.parse::<usize>()
                    && (1..=count).contains(&i)
                    && !key.modifiers.shift
                {
                    self.toggle(i - 1, window, cx);
                } else if let Some(text) = key
                    .key_char
                    .as_ref()
                    .filter(|s| !s.is_empty() && !s.chars().any(char::is_control))
                {
                    if draft.current().is_secret && draft.current().allows_other {
                        draft.choose(count - 1, false);
                        draft.set_text(format!("{}{text}", draft.text()));
                        self.update_answer(true, window, cx);
                    } else if draft.request.in_turn() && !draft.current().is_secret {
                        self.insert(text.clone(), window, cx);
                    } else {
                        return;
                    }
                } else {
                    return;
                }
            }
        }
        cx.stop_propagation();
        window.prevent_default();
        cx.notify();
    }

    pub(crate) fn question_card(
        &self,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> impl IntoElement {
        let draft = self.question.as_ref().expect("active question");
        let spec = draft.current();
        let resolving = self.busy == Some(Busy::Answer);
        let header = row()
            .gap(px(8.))
            .child(
                div()
                    .flex_1()
                    .font_weight(FontWeight::MEDIUM)
                    .child(spec.question.clone()),
            )
            .child(
                tool("dismiss", IconName::X, "Dismiss without answering", cx)
                    .on_click(cx.listener(|this, _, w, cx| this.respond(None, w, cx))),
            );
        let mut options = column().gap(px(2.));
        for index in 0..spec.count() {
            let selected = draft.selected(index);
            let highlighted = self.question_focus.is_focused(window) && index == draft.highlight;
            let symbol = if selected {
                IconName::CircleCheck
            } else {
                IconName::Circle
            };
            let theme = cx.theme();
            let hover = theme.foreground.opacity(0.06);
            let mut option = row()
                .id(("answer", index))
                .w_full()
                .gap(px(10.))
                .px(px(10.))
                .py(px(6.))
                .rounded(px(6.))
                .when(highlighted, |s| {
                    s.bg(theme.primary).text_color(theme.primary_foreground)
                })
                .when(!highlighted, |s| {
                    s.when(selected, |s| s.bg(theme.foreground.opacity(0.12)))
                        .hover(move |s| s.bg(hover))
                })
                .cursor_pointer()
                .child(icon(symbol, 13.))
                .child(div().flex_1().child(spec.label(index).to_owned()))
                .on_click(cx.listener(move |this, _, w, cx| this.toggle(index, w, cx)));
            if let Some(option_info) = spec
                .options
                .get(index)
                .filter(|o| !o.description.is_empty())
            {
                let info = option_info.description.clone();
                option = option.child(
                    div()
                        .id(("answer-info", index))
                        .child(icon(IconName::Info, 13.))
                        .tooltip(move |w, cx| Tooltip::new(info.clone()).build(w, cx)),
                );
            }
            options = options.child(option);
        }
        let caption = if draft.request.questions.len() > 1 {
            format!(
                "Question {} of {}",
                draft.page + 1,
                draft.request.questions.len()
            )
        } else {
            "Question".to_string()
        };
        controls::surface(cx)
            .id("question")
            .p(px(12.))
            .gap(px(10.))
            .text_size(px(12.))
            .max_h(px(330.))
            .overflow_y_scroll()
            .track_focus(&self.question_focus)
            .on_key_down(cx.listener(Self::answer_key))
            .capture_action(cx.listener(|this, _: &Escape, w, cx| {
                this.escape_question(w, cx);
                cx.stop_propagation();
            }))
            .when(draft.request.in_turn(), |s| {
                s.child(
                    div()
                        .text_size(px(11.))
                        .text_color(cx.theme().muted_foreground)
                        .child(caption),
                )
            })
            .when(draft.page == 0 && !draft.request.message.is_empty(), |s| {
                s.child(draft.request.message.clone())
            })
            .child(header)
            .child(options.flex_none())
            .when(draft.other() || draft.feedback(), |s| {
                if spec.is_secret {
                    s.child(Input::new(&self.secret).small().readonly(resolving))
                } else {
                    s.child(
                        Textarea::new(&self.answer)
                            .small()
                            .text_size(px(13.))
                            .max_h(px(120.))
                            .readonly(resolving),
                    )
                }
            })
            .child(
                row()
                    .flex_none()
                    .gap(px(4.))
                    .justify_end()
                    .when(spec.back_option_label.is_some(), |s| {
                        s.child(
                            tool("answer-back", IconName::ArrowLeft, "Back", cx)
                                .on_click(cx.listener(|this, _, w, cx| this.back(w, cx))),
                        )
                    })
                    .when(draft.page > 0, |s| {
                        s.child(
                            tool("answer-prev", IconName::ArrowLeft, "Previous question", cx)
                                .on_click(cx.listener(|this, _, w, cx| this.page(false, w, cx))),
                        )
                    })
                    .when(resolving, |s| {
                        s.child("Submitting response…").child(controls::spinner())
                    })
                    .when(!resolving && !draft.last(), |s| {
                        s.child(
                            tool("answer-next", IconName::ArrowRight, "Next question", cx)
                                .on_click(cx.listener(|this, _, w, cx| this.page(true, w, cx))),
                        )
                    })
                    .when(!resolving && draft.last(), |s| {
                        s.child(
                            controls::submit(
                                "answer-send",
                                IconName::ArrowUp,
                                "Submit answers",
                                draft.answers().is_some(),
                                cx,
                            )
                            .on_click(cx.listener(|this, _, w, cx| this.next_answer(w, cx))),
                        )
                    }),
            )
    }
}
