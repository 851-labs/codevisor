use super::*;
use gpui::{Div, prelude::*};
use gpui_component::button::Button;

impl Shell {
    pub(in crate::shell) fn runner_return_panel(&self, cx: &Context<Self>) -> Option<Div> {
        let pending = self.machines.runner.as_ref()?;
        let id = pending.id;
        let (status, label) = match &pending.status {
            Status::Working => return Some(self.reconnecting("sandbox", cx)),
            Status::Review(_) => (
                "Cloud replaced the sandbox for this chat. Reconnecting may resume the work that was interrupted.",
                "Reconnect and Resume",
            ),
            Status::Retry => (
                "Couldn’t reconnect to the sandbox. Check the connection and try again.",
                "Try Again",
            ),
        };
        let button = Button::new("resume-sandbox")
            .label(label)
            .on_click(cx.listener(move |shell, _, w, cx| shell.accept_runner(id, w, cx)));
        Some(self.recovery_panel(status.into(), Some(button), cx))
    }

    fn accept_runner(&mut self, id: Uuid, w: &mut Window, cx: &mut Context<Self>) {
        if !self.returning_to_runner(id) {
            return;
        }
        let Some(pending) = &mut self.machines.runner else {
            return;
        };
        let target = match &pending.status {
            Status::Review(target) => Some(target.clone()),
            Status::Retry => pending.progress.target.clone(),
            Status::Working => return,
        };
        pending.id = Uuid::new_v4();
        pending.progress = Progress {
            target,
            ..Progress::default()
        };
        pending.status = Status::Working;
        self.poll_runner(false, w, cx);
        cx.notify();
    }
}
