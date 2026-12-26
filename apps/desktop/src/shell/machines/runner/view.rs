use super::*;
use gpui::Div;
use gpui_component::button::Button;

impl Shell {
    pub(in crate::shell) fn runner_return_panel(&self, cx: &Context<Self>) -> Option<Div> {
        let pending = self.machines.runner.as_ref()?;
        let id = pending.id;
        let sending = pending.composer.queued();
        let (status, label) = match &pending.status {
            Status::Working => return Some(self.reconnecting("sandbox", cx)),
            Status::Saving(_) => {
                return Some(self.recovery_panel("Saving your message…".into(), None, cx));
            }
            Status::Waking => {
                let text = if sending {
                    "Waking the sandbox to send your message…"
                } else {
                    "Waking the sandbox…"
                };
                return Some(self.recovery_panel(text.into(), None, cx));
            }
            Status::Paused(paused) if paused.replacing() => (
                "The sandbox is unavailable. Cloud can recover this chat on a new machine, but unsaved files may be lost.",
                if sending {
                    "Recover and Send"
                } else {
                    "Recover Sandbox"
                },
            ),
            Status::Paused(paused) => (
                paused.wake_failure().unwrap_or(if sending {
                    "Your message is waiting for the sandbox."
                } else {
                    "This sandbox is paused. Wake it to continue the chat."
                }),
                if sending {
                    "Wake and Send"
                } else {
                    "Wake Sandbox"
                },
            ),
            Status::Review(_) if sending => (
                "Cloud replaced this sandbox. Review the new machine in Sandboxes or reconnect to send your waiting message.",
                "Reconnect and Send",
            ),
            Status::Review(_) => (
                "Cloud replaced the sandbox for this chat. Reconnecting may resume the work that was interrupted.",
                "Reconnect and Resume",
            ),
            Status::Retry if sending => (
                "Your message is saved. Try again to reconnect and send it.",
                "Try Again",
            ),
            Status::Retry => (
                "Couldn’t reconnect to the sandbox. Check the connection and try again.",
                "Try Again",
            ),
        };
        let button = Button::new("resume-sandbox")
            .label(label)
            .on_click(cx.listener(move |shell, _, w, cx| shell.accept_runner(id, w, cx)));
        let content = match &pending.status {
            Status::Paused(request) => Some(pending.composer.panel(
                id,
                &pending.chat.title,
                if request.replacing() {
                    "Recover and Send"
                } else {
                    "Wake and Send"
                },
                cx,
            )),
            _ => None,
        };
        Some(self.recovery_content(status.into(), content, Some(button), cx))
    }

    fn accept_runner(&mut self, id: Uuid, w: &mut Window, cx: &mut Context<Self>) {
        if !self.returning_to_runner(id) {
            return;
        }
        let Some(pending) = &mut self.machines.runner else {
            return;
        };
        let target = match &pending.status {
            Status::Paused(_) if pending.composer.queued() => {
                return self.send_to_runner(id, w, cx);
            }
            Status::Paused(paused) => {
                let paused = paused.clone();
                return self.wake_runner(*paused, w, cx);
            }
            Status::Review(target) => Some(target.clone()),
            Status::Retry => pending.progress.target.clone(),
            Status::Working | Status::Waking | Status::Saving(_) => return,
        };
        pending.id = Uuid::new_v4();
        pending.progress = Progress {
            target,
            waking: pending.progress.waking.take(),
            ..Progress::default()
        };
        pending.status = Status::Working;
        self.poll_runner(false, w, cx);
        cx.notify();
    }
}
