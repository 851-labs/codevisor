use super::{Identity, Launcher, Target};
use gpui::{Context, PromptButton, PromptLevel, Window};

impl Identity {
    pub(super) fn reset_runner(&mut self, expected: &Self) -> bool {
        if self != expected || !self.runner_staged() {
            return false;
        }
        *self = Self::default();
        true
    }
}

impl Launcher {
    pub(super) fn can_restart_runner(&self) -> bool {
        self.draft.identity.runner_staged()
            && self.draft.target.pane().is_none()
            && !self.readonly()
            && self.menu.is_none()
            && !self.fleet.waiting_for_connection()
    }

    pub(super) fn restart_runner(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_restart_runner() || window.has_active_prompt() {
            return;
        }
        let expected = self.draft.identity.clone();
        let answer = window.prompt(
            PromptLevel::Warning,
            "Start a new draft with this message?",
            Some("The previous message may already have arrived. Check the conversation before sending again. Starting over keeps your text and leaves existing chats and sandboxes running."),
            &[PromptButton::cancel("Cancel"), PromptButton::new("Start Over")],
            cx,
        );
        cx.spawn_in(window, async move |launcher, cx| {
            if matches!(answer.await, Ok(1)) {
                let _ = cx.update(|window, cx| {
                    let _ = launcher.update(cx, |launcher, cx| {
                        launcher.restart_confirmed(&expected, window, cx)
                    });
                });
            }
        })
        .detach();
    }

    fn restart_confirmed(
        &mut self,
        expected: &Identity,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.can_restart_runner() || !self.draft.identity.reset_runner(expected) {
            return;
        }
        self.sandbox = Default::default();
        self.draft.sandbox = None;
        if self.client.is_runner() || self.draft.destination.as_ref().is_some_and(|d| d.runner) {
            self.draft.target = Target::Scratch;
            if let Some(owner) = self.fleet.route(&self.draft.owner) {
                self.client = owner.client.clone();
                self.draft.destination = None;
                self.draft.machine.clone_from(&self.draft.owner);
            }
        }
        self.clear_destination_state(cx);
        self.save_draft(cx);
        self.reload(cx);
        self.focus(window, cx);
        cx.notify();
    }
}
