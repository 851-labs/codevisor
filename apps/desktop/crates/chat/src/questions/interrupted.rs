use crate::{BotState, ChatPane, question::Draft};
use gpui::{Context, Focusable, Window};
use std::ops::Range;

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum Editing {
    Answer(Range<usize>),
    Message,
}

impl Editing {
    pub(super) fn restore(self, draft: &Draft, resumed: bool, focused: bool) -> Option<Self> {
        if !resumed || !focused {
            return None;
        }
        if let Self::Answer(range) = &self
            && (!draft.accepts_text() || draft.text().get(range.clone()).is_none())
        {
            return None;
        }
        Some(self)
    }
}

impl ChatPane {
    pub(crate) fn suspend_question(
        &mut self,
        state: BotState,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let editing = if self.editor.focus_handle(cx).is_focused(window) {
            Some(Editing::Message)
        } else if self.answer.focus_handle(cx).is_focused(window) {
            Some(Editing::Answer(self.answer.read(cx).selected_range()))
        } else {
            None
        };
        if editing.is_some() || self.question_focus.contains_focused(window, cx) {
            self.pane_focus.focus(window, cx);
        }
        if state == BotState::Archived {
            self.interrupted_answer = None;
        }
        if self
            .retention
            .suspend_question(&mut self.question, state, self.busy)
        {
            self.reset_question(window, cx);
            if state == BotState::Loading {
                self.interrupted_answer = editing;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn draft() -> Draft {
        let mut draft = Draft::new(
            serde_json::from_value(json!({
                "questionId":"shape", "questions":[{
                    "id":"a","allowsOther":true,"options":[{"label":"Circle"}]
                }]
            }))
            .unwrap(),
        );
        draft.choose(1, false);
        draft.set_text("Octagón".into());
        draft
    }

    #[test]
    fn reconnect_uses_the_prior_editor_and_selection_for_the_resumed_question() {
        let draft = draft();
        assert_eq!(
            Editing::Answer(2..7).restore(&draft, true, true),
            Some(Editing::Answer(2..7))
        );
        assert_eq!(
            Editing::Message.restore(&draft, true, true),
            Some(Editing::Message)
        );
    }

    #[test]
    fn a_replacement_form_or_different_focus_never_takes_the_old_caret() {
        let draft = draft();
        assert_eq!(Editing::Answer(0..0).restore(&draft, false, true), None);
        assert_eq!(Editing::Answer(0..0).restore(&draft, true, false), None);
        assert_eq!(Editing::Message.restore(&draft, true, false), None);
        assert_eq!(Editing::Answer(1..6).restore(&draft, true, true), None);
        assert_eq!(Editing::Answer(0..90).restore(&draft, true, true), None);
    }
}
