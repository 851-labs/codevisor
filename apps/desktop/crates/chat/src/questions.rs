mod interrupted;
mod runner;
pub(crate) use interrupted::Editing;

pub(crate) use runner::runner_answer_receipt;

use gpui::{Context, Focusable, KeyDownEvent, Window};
use gpui_component::input::InputEvent;
use std::time::Duration;

use crate::{
    ChatPane,
    question::{Answers, Draft, Request},
    question_keys::Command,
    submission::Busy,
};

impl ChatPane {
    pub(crate) fn invalidate_question(&self, reveal: bool, cx: &mut Context<Self>) {
        self.transcript
            .update(cx, |pane, cx| pane.invalidate_question(reveal, cx));
    }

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
        if !draft.accepts_text()
            || draft.current().is_secret != secret
            || self.busy == Some(Busy::Answer)
        {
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
                self.invalidate_question(false, cx);
            }
            InputEvent::PressEnter { shift: false, .. } if !self.composing_answer(cx) => {
                self.next_answer(window, cx)
            }
            _ => {}
        }
        cx.notify();
    }

    pub(crate) fn composing_answer(&self, cx: &gpui::App) -> bool {
        self.answer.read(cx).is_composing() || self.secret.read(cx).is_composing()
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
        let reset = if self.api.client.is_runner() {
            runner::sync(&mut self.question, request, &mut self.busy, &mut self.error)
        } else {
            Draft::sync(&mut self.question, request)
        };
        if !reset {
            self.invalidate_question(false, cx);
            cx.notify();
            return;
        }
        self.reset_question(window, cx);
    }

    fn reset_question(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let focused = self.question_focus.contains_focused(window, cx)
            || self
                .setup
                .as_ref()
                .is_some_and(|flow| flow.focused(window, cx))
            || self.editor.focus_handle(cx).is_focused(window)
            || self
                .menu
                .picker
                .as_ref()
                .is_some_and(|picker| picker.focus_handle(cx).is_focused(window));
        self.advance = None;
        self.option_scroll = gpui::ScrollHandle::new();
        let resumed = self
            .question
            .as_mut()
            .is_some_and(|draft| self.retention.resume_question(draft));
        let editing = self.interrupted_answer.take().and_then(|target| {
            target.restore(
                self.question.as_ref()?,
                resumed,
                self.pane_focus.is_focused(window) && self.can_compose(cx),
            )
        });
        self.setup = self
            .question
            .as_ref()
            .and_then(|q| q.request.setup())
            .map(|kind| crate::setup::Flow::new(kind, self.api.client.clone(), cx));
        if self.question.is_some() {
            self.menu.close();
        }
        self.sync_answer_inputs(window, cx);
        if let Some(editing) = editing {
            self.invalidate_question(true, cx);
            match editing {
                Editing::Message => self.focus_editor(window, cx),
                Editing::Answer(range) => {
                    self.answer
                        .update(cx, |input, cx| input.set_selected_range(range, cx));
                    self.focus_answer(window, cx);
                }
            }
        } else if focused {
            if self.question.as_ref().is_some_and(Draft::accepts_text) {
                self.focus_answer(window, cx);
            } else {
                self.focus(window, cx);
            }
        } else {
            self.invalidate_question(false, cx);
        }
        cx.notify();
    }

    fn sync_answer_inputs(&self, window: &mut Window, cx: &mut Context<Self>) {
        let draft = self.question.as_ref();
        let placeholder = if draft.is_some_and(Draft::feedback) {
            "What should change? (optional)"
        } else {
            "Type your answer"
        };
        let secret = draft.is_some_and(|d| d.current().is_secret);
        let text = draft.map_or("", Draft::text);
        let secret_text = if secret { text } else { "" };
        let answer_text = if secret { "" } else { text };
        self.secret.update(cx, |input, cx| {
            if input.value().as_ref() != secret_text {
                input.set_value(secret_text.to_owned(), window, cx);
            }
        });
        self.answer.update(cx, |input, cx| {
            input.set_placeholder(placeholder, window, cx);
            if input.value().as_ref() != answer_text {
                input.set_value(answer_text.to_owned(), window, cx);
                let end = input.text().len();
                input.set_selected_range(end..end, cx);
            }
        });
    }

    fn focus_answer(&self, window: &mut Window, cx: &mut Context<Self>) {
        let secret = self
            .question
            .as_ref()
            .is_some_and(|d| d.current().is_secret);
        let handle = if secret {
            self.secret.focus_handle(cx)
        } else {
            self.answer.focus_handle(cx)
        };
        handle.focus(window, cx);
    }

    pub(crate) fn update_answer(&self, focus: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(draft) = &self.question else {
            return;
        };
        self.sync_answer_inputs(window, cx);
        self.invalidate_question(true, cx);
        self.reveal_option.set(true);
        if focus && draft.accepts_text() {
            self.focus_answer(window, cx);
        } else {
            self.question_focus.focus(window, cx);
        }
        cx.notify();
    }

    pub(crate) fn page(&mut self, forward: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy.is_some() {
            return;
        }
        self.advance = None;
        if let Some(draft) = &mut self.question {
            draft.navigate(forward);
            self.option_scroll.scroll_to_item(draft.highlight);
        }
        self.update_answer(false, window, cx);
    }

    pub(crate) fn toggle(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy.is_some() {
            return;
        }
        let Some(draft) = &mut self.question else {
            return;
        };
        self.advance = None;
        if draft.choose(index, true) {
            let page = draft.page;
            self.advance = Some(cx.spawn_in(window, async move |weak, cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(250))
                    .await;
                let _ = weak.update_in(cx, |this, w, cx| {
                    if this.question.as_ref().is_some_and(|draft| {
                        draft.should_advance(page, this.question_focus.is_focused(w))
                    }) {
                        this.page(true, w, cx);
                    }
                });
            }));
        }
        let focus = draft.feedback() || (draft.other() && index == draft.current().options.len());
        self.update_answer(focus, window, cx);
    }

    pub(crate) fn next_answer(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(draft) = &self.question else {
            return;
        };
        if draft.other() && draft.text().trim().is_empty() {
            self.update_answer(true, window, cx);
        } else if !draft.last() {
            self.page(true, window, cx);
        } else if let Some(answers) = draft.answers() {
            self.respond(Some(answers), window, cx);
        }
    }

    pub(crate) fn respond(
        &mut self,
        answers: Option<Answers>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(draft) = &self.question else {
            return;
        };
        if answers.is_some() && draft.request.setup().is_some() {
            return;
        }
        self.advance = None;
        let action = if self.api.client.is_runner() {
            let pending = self.transcript.read(cx).pending_question();
            let Some(action) = runner::response(&draft.request, pending, answers) else {
                self.sync_active_question(window, cx);
                return;
            };
            action
        } else {
            let plan = if self.bot.conversation() {
                None
            } else {
                self.configuration.plan()
            };
            crate::question::response(&draft.request, answers, plan)
        };
        self.execute(action, window, cx);
    }

    pub(crate) fn back(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(answer) = self.question.as_ref().and_then(Draft::back_answer) {
            self.respond(Some(answer), window, cx);
        } else {
            self.page(false, window, cx);
        }
    }

    pub(crate) fn escape_question(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.busy == Some(Busy::Answer) {
            return;
        }
        self.advance = None;
        if self
            .question
            .as_mut()
            .is_some_and(|d| d.info.take().is_some())
            || self.answering(window, cx)
        {
            self.question_focus.focus(window, cx);
        } else if self.question.as_ref().is_some_and(|d| d.request.inline()) {
            self.focus_editor(window, cx);
        } else {
            self.respond(None, window, cx);
        }
        cx.notify();
    }

    pub(crate) fn answer_key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.question_focus.is_focused(window) {
            self.apply_question_key(event, window, cx);
        }
    }

    pub(crate) fn apply_question_key(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.busy.is_some() {
            return;
        }
        let Some(draft) = &mut self.question else {
            return;
        };
        let Some(command) = draft.key(event) else {
            return;
        };
        if !self.question_focus.is_focused(window)
            && !matches!(command, Command::Composer(_) | Command::Handled)
        {
            self.question_focus.focus(window, cx);
        }
        match command {
            Command::Highlight => {
                self.reveal_option.set(true);
                self.option_scroll.scroll_to_item(draft.highlight);
            }
            Command::Back => self.back(window, cx),
            Command::Forward => self.page(true, window, cx),
            Command::Escape => self.escape_question(window, cx),
            Command::Toggle(index) => self.toggle(index, window, cx),
            Command::Advance => self.next_answer(window, cx),
            Command::Edit => {
                self.advance = None;
                self.update_answer(true, window, cx);
            }
            Command::Composer(text) => {
                self.advance = None;
                self.insert(text.into(), window, cx);
            }
            Command::Handled => {}
        }
        cx.stop_propagation();
        window.prevent_default();
        cx.notify();
    }
}
