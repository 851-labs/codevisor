use super::*;
use gpui::Div;
use gpui_component::button::Button;

fn controls(power: SandboxPower) -> (&'static str, &'static str, &'static str) {
    match power {
        SandboxPower::Paused => (
            "This sandbox is paused. Wake it to continue the chat.",
            "Wake Sandbox",
            "Wake and Send",
        ),
        SandboxPower::Waking => (
            "The sandbox is starting. Reconnect when it’s ready.",
            "Reconnect",
            "Reconnect and Send",
        ),
        SandboxPower::Ready => (
            "Your sandbox is available. Reconnect to continue the chat.",
            "Reconnect",
            "Reconnect and Send",
        ),
    }
}

impl Shell {
    pub(in crate::shell) fn guest_return_panel(&self, cx: &Context<Self>) -> Option<Div> {
        let active = self.machines.guest.as_ref()?;
        let id = active.id;
        let panel = match &active.state {
            State::Looking => self.recovery_panel("Checking the sandbox…".into(), None, cx),
            State::Preparing(target) if target.power() == SandboxPower::Paused => {
                self.recovery_panel("Waking the sandbox…".into(), None, cx)
            }
            State::Preparing(_) | State::Connecting(_) => self.reconnecting("sandbox", cx),
            State::Retry => {
                let button = Button::new("check-guest")
                    .label("Check Again")
                    .on_click(cx.listener(move |shell, _, w, cx| {
                        if shell.returning_to_guest(id) {
                            shell.find_guest(w, cx);
                        }
                    }));
                self.recovery_panel(
                    "Couldn’t verify the sandbox. Check that its owner is connected and try again."
                        .into(),
                    Some(button),
                    cx,
                )
            }
            State::Offer(target) => {
                let (explanation, reconnect, send) = controls(target.power());
                let content = active.composer.panel(id, &active.chat.title, send, cx);
                let submit = active.composer.queued();
                let button = Button::new("resume-guest")
                    .label(if submit { send } else { reconnect })
                    .on_click(
                        cx.listener(move |shell, _, w, cx| shell.resume_guest(id, submit, w, cx)),
                    );
                self.recovery_content(
                    target.wake_failure().unwrap_or(explanation).into(),
                    Some(content),
                    Some(button),
                    cx,
                )
            }
        };
        Some(panel)
    }
}
