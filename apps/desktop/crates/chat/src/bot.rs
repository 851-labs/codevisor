use crate::{
    ChatPane,
    action::{Action, Delivery},
    config::Pick,
    submission::Busy,
};
use gpui::{App, Context, Focusable, Window};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum BotState {
    #[default]
    Loading,
    Ordinary,
    Active,
    Archived,
}

impl ChatPane {
    pub fn session_id(&self) -> &str {
        &self.session_id
    }

    pub fn set_bot_state(&mut self, state: BotState, window: &mut Window, cx: &mut Context<Self>) {
        self.outbox
            .update(cx, |outbox, cx| outbox.set_bot_state(state, cx));
        self.sync_bot_state(window, cx);
    }

    pub fn can_call_bot(&self, cx: &App) -> bool {
        self.bot == BotState::Active && self.can_compose(cx)
    }

    pub(crate) fn can_compose(&self, cx: &App) -> bool {
        self.writable_session(cx) && !self.has_open_bot_thread(cx)
    }

    pub(crate) fn writable_session(&self, cx: &App) -> bool {
        self.bot.can_write(self.outbox.read(cx).bot)
    }

    pub(crate) fn sync_bot_state(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let state = self.outbox.read(cx).bot;
        if self.bot == state {
            return;
        }
        if !state.writable() && self.editor.focus_handle(cx).is_focused(window) {
            self.pane_focus.focus(window, cx);
        }
        self.bot = state;
        self.menu.close();
        self.menu.bot_controls = false;
        self.recall_task = None;
        if state == BotState::Ordinary
            && let Some(detail) = &self.detail
        {
            self.outbox
                .update(cx, |outbox, cx| outbox.reconcile_queue(detail, cx));
        }
        if state != BotState::Ordinary {
            self.skills_task = None;
            if self.busy == Some(Busy::Uploading) {
                self.busy = None;
            }
        }
        if !state.writable() {
            self.plugin = None;
            self.advance = None;
        }
        self.transcript.update(cx, |pane, cx| {
            if state != BotState::Loading {
                pane.set_bot_conversation(state.conversation(), cx);
            }
            pane.set_bot_archived(!state.writable(), cx);
        });
        if state != BotState::Loading {
            let placeholder = if state.conversation() {
                "Message"
            } else {
                "Do something"
            };
            self.editor.update(cx, |editor, cx| {
                editor.set_placeholder(placeholder, window, cx)
            });
        }
        if state.conversation() {
            self.restore_bot_draft(window, cx);
        }
        self.sync_slash(cx);
        self.sync_active_question(window, cx);
        self.invalidate_question(false, cx);
        self.sync_previews(window, cx);
        if self.pane_focus.is_focused(window) && self.can_compose(cx) {
            self.focus(window, cx);
        }
        cx.notify();
    }

    pub(crate) fn sync_active_question(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let request = if self.writable_session(cx) {
            if self.has_open_bot_thread(cx) {
                return;
            }
            self.transcript
                .read(cx)
                .pending_question()
                .filter(|request| !request.approval || !self.api.client.is_runner())
        } else {
            None
        };
        if request != self.question.as_ref().map(|draft| &draft.request) {
            self.sync_question(request.cloned(), window, cx);
        }
    }
}

impl BotState {
    fn can_write(self, current: Self) -> bool {
        self == current && self.writable()
    }

    pub(crate) fn writable(self) -> bool {
        matches!(self, Self::Ordinary | Self::Active)
    }

    pub(crate) fn conversation(self) -> bool {
        matches!(self, Self::Active | Self::Archived)
    }

    pub(crate) fn delivery(
        self,
        requested: Delivery,
        after_sequence: Option<u64>,
    ) -> Option<Delivery> {
        match self {
            Self::Ordinary => Some(requested),
            Self::Active => Some(Delivery::Bot { after_sequence }),
            Self::Loading | Self::Archived => None,
        }
    }

    pub(crate) fn allows(self, action: &Action) -> bool {
        match self {
            Self::Ordinary => true,
            Self::Active => matches!(
                action,
                Action::Answer { .. }
                    | Action::Plan { .. }
                    | Action::CancelResume(_)
                    | Action::Pick(Pick::Config { .. })
                    | Action::ChooseModel(_)
            ),
            Self::Loading | Self::Archived => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::action::Prompt;

    #[test]
    fn the_shared_state_blocks_input_before_an_open_pane_has_updated() {
        use BotState::*;
        for pane in [Loading, Archived, Active, Ordinary] {
            for current in [Loading, Archived, Active, Ordinary] {
                let writable = matches!((pane, current), (Ordinary, Ordinary) | (Active, Active));
                assert_eq!(pane.can_write(current), writable);
            }
        }
        for state in [Loading, Archived] {
            assert!(state.delivery(Delivery::Steer, None).is_none());
            assert!(state.delivery(Delivery::Queue, None).is_none());
            assert!(!state.allows(&Action::CancelResume(
                desktop_transcript::CancelAutoResume {
                    assistant_id: "turn".into(),
                    schedule: Default::default()
                }
            )));
        }
    }

    #[test]
    fn a_bot_send_uses_its_message_id_and_omits_the_agent_queue_policy() {
        for requested in [Delivery::Steer, Delivery::Queue] {
            let delivery = BotState::Active.delivery(requested, Some(18)).unwrap();
            assert_eq!(
                delivery,
                Delivery::Bot {
                    after_sequence: Some(18)
                }
            );
            let prompt = Prompt::new("hello".into(), Vec::new(), delivery);
            let body = serde_json::to_value(prompt).unwrap();
            assert!(body.get("delivery").is_none());
            assert!(body.get("afterSequence").is_none());
            assert_eq!(body["messageId"], body["clientActionId"]);
            assert_eq!(
                BotState::Ordinary.delivery(requested, None),
                Some(requested)
            );
        }
        assert!(!BotState::Active.allows(&Action::Stop));
        assert!(BotState::Ordinary.allows(&Action::Stop));
    }
}
