use super::*;
use roster::Machine;
use std::time::Duration;

fn roster_note(session: &Session, empty: bool) -> Option<&'static str> {
    if session.refresh.is_some() {
        return Some("Refreshing machines…");
    }
    if session.waiting_for_roster() {
        return Some("Couldn’t refresh machines. Retrying automatically…");
    }
    if !empty {
        return None;
    }
    if session.refresh_error.is_some() || session.hub_error.is_some() {
        return Some("Machines unavailable.");
    }
    Some("No machines connected.")
}

impl View<'_, '_> {
    pub(super) fn machines(&self, session: &Session) -> Div {
        let mut machines: Vec<_> = session.roster.machines().collect();
        machines.sort_by(|a, b| a.name.cmp(&b.name));
        let mut card = self.card();
        if let Some(note) = roster_note(session, machines.is_empty()) {
            card = card.child(self.note(note));
        }
        for (index, machine) in machines.into_iter().enumerate() {
            if index > 0 {
                card = card.child(div().h(px(1.)).bg(self.cx.theme().border));
            }
            card = card.child(self.machine_row(session, machine));
        }

        let mut section = column()
            .gap(px(8.))
            .child(div().font_weight(FontWeight::SEMIBOLD).child("Machines"))
            .child(card);
        let error = session.refresh_error;
        #[cfg(feature = "relay")]
        let error = error.or_else(|| session.remotes.pins.as_ref().err().copied());
        if let Some(error) = error {
            section = section.child(
                row()
                    .gap(px(8.))
                    .child(
                        self.note(error.to_string())
                            .flex_1()
                            .text_color(self.cx.theme().danger),
                    )
                    .child(
                        self.button("Try Again", |pane, _, cx| {
                            pane.refresh_machines(Duration::ZERO, cx)
                        })
                        .disabled(session.refresh.is_some())
                        .loading(session.refresh.is_some()),
                    ),
            );
        }
        section.child(self.note("To add a machine, install Codevisor on it and run “codevisor auth login” to sign in to your Codevisor Cloud account."))
    }

    fn machine_row(&self, session: &Session, machine: &Machine) -> Div {
        let symbol = match machine.icon.as_deref() {
            Some("laptopcomputer") => I::Laptop,
            Some("pc" | "macpro.gen3") => I::Computer,
            Some("macmini" | "macstudio") => I::HardDrive,
            Some("server.rack") => I::Server,
            Some("cloud" | "cloud.fill") => I::Cloud,
            Some("terminal") => I::SquareTerminal,
            _ => I::Monitor,
        };
        let description = column()
            .flex_1()
            .min_w_0()
            .gap(px(2.))
            .child(div().truncate().child(machine.name.clone()))
            .child(self.note("Codevisor Cloud"));
        let line = row()
            .gap(px(10.))
            .child(icon(symbol, 20.))
            .child(description);
        if session.is_local(machine.id()) {
            return line.child(self.note(if cfg!(target_os = "macos") {
                "This Mac"
            } else {
                "This computer"
            }));
        }
        #[cfg(feature = "relay")]
        return line.child(self.machine_action(session, machine));
        #[cfg(not(feature = "relay"))]
        line.child(self.note(if machine.target.online {
            "Online"
        } else {
            "Offline"
        }))
    }

    #[cfg(feature = "relay")]
    fn machine_action(&self, session: &Session, machine: &Machine) -> Div {
        use remote::Status;
        let status = session.remotes.status(machine);
        let mut actions = row().gap(px(6.)).flex_none();
        let label = match status {
            Status::Unavailable(text) => return actions.child(self.note(text)),
            Status::Connecting => {
                return actions
                    .child(Spinner::new().small())
                    .child(self.note("Connecting…"));
            }
            Status::KeyChanged => "Key Changed",
            Status::Connect => "Connect",
            Status::Connected => {
                actions = actions.child(self.note("Connected").text_color(self.cx.theme().success));
                "Open"
            }
            Status::Retry => {
                actions = actions.child(
                    self.note("Connection failed")
                        .text_color(self.cx.theme().danger),
                );
                "Try Again"
            }
        };
        let target = machine.target.clone();
        let id = gpui::SharedString::from(format!("cloud-machine-{}", machine.id()));
        let button = Button::new(id)
            .label(label)
            .small()
            .compact()
            .accessibility_label(format!("{label} {}", machine.name))
            .disabled(self.p.busy())
            .on_click(
                self.cx
                    .listener(move |pane, _, _, cx| pane.select_machine(&target, cx)),
            );
        if status == Status::KeyChanged {
            return actions.child(
                button
                    .ghost()
                    .icon(I::ShieldAlert)
                    .text_color(self.cx.theme().warning)
                    .tooltip("This machine’s encryption key changed — click to review"),
            );
        }
        actions.child(button)
    }

    #[cfg(feature = "relay")]
    pub(super) fn trust_key(&self, review: &pins::Review) -> Div {
        let warning = format!(
            "“{}” is presenting a different encryption key than the one this device remembers. That happens if the machine was re-provisioned — but it can also mean something between you and the machine is intercepting traffic. Only trust the new key if you expected this change.",
            review.name
        );
        let key = |label: &'static str, text: &str| {
            column().gap(px(2.)).child(self.note(label)).child(
                div()
                    .font_family(self.cx.theme().mono_font_family.clone())
                    .text_size(px(12.))
                    .child(text.to_owned()),
            )
        };
        let body = column().gap(px(14.)).child(warning).child(
            self.card()
                .child(key("Remembered key", &review.previous))
                .child(key("New key", &review.presented)),
        );
        let review = review.clone();
        self.sheet(
            format!("Trust the new key for “{}”?", review.name),
            body,
            self.footer().child(
                self.button("Trust New Key", move |p, _, cx| p.trust_key(&review, cx))
                    .danger()
                    .loading(self.p.committing),
            ),
        )
    }
}
