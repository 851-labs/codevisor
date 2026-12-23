use super::*;
use crate::{
    machine::Machine,
    setup::{Action, Desktop, Screen, State},
};

impl View<'_, '_> {
    pub(super) fn local_details(&self, machine: &Machine) -> Div {
        let detail = &self.pane.detail;
        let mut body = self.stack();
        for warning in &detail.warnings {
            body = body.child(self.warning(warning.clone()));
        }
        if let Some(desktop) = &detail.desktop {
            body = body.child(self.desktop(desktop, machine));
            if let Some(screen) = &desktop.screen {
                body = body.child(self.screen(screen));
            }
        }
        if let Some(stats) = &detail.stats {
            let mut usage = vec![self.line("CPU", stats.cpu.summary())];
            if let Some(gpu) = &stats.gpu {
                usage.push(self.line("GPU", gpu.summary()));
            }
            usage.push(self.line("Memory", stats.memory.summary()));
            if let Some(disk) = &stats.disk {
                usage.push(self.line("Disk", disk.summary()));
            }
            let minutes = stats.uptime_seconds as u64 / 60;
            usage.push(self.line("Uptime", format!("{}h {}m", minutes / 60, minutes % 60)));
            body = body.child(self.section("Usage", usage));
        }
        body
    }

    fn desktop(&self, desktop: &Desktop, machine: &Machine) -> Div {
        let mut rows = vec![self.pair(
            desktop.description().to_owned(),
            format!("{} · {}", desktop.account, desktop.system),
        )];
        if let Some(old) = &desktop.old_desktop {
            rows.push(self.line("Older desktop", old.units.join(", ")));
        }
        if !desktop.missing.is_empty() {
            rows.push(self.line("Missing packages", desktop.missing.join(", ")));
        }
        if let Some(problem) = &desktop.problem {
            rows.push(self.warning(crate::ui::sandboxes::safe_line(problem)));
        }
        if desktop.failure.is_some() {
            rows.push(self.warning("Desktop setup failed. Check the machine or try again."));
        }
        if desktop.needs_admin() {
            rows.push(self.note("An administrator needs to run this command on the machine."));
            rows.push(
                div().child(
                    desktop
                        .setup_command
                        .clone()
                        .unwrap_or_else(|| "codevisor desktop setup".into()),
                ),
            );
        }
        if let Some(hint) = &desktop.start_at_boot_hint {
            rows.push(self.line("Start at boot", hint.clone()));
        }
        let mut section = self.section("Desktop", rows);
        let mut actions = self.actions();
        if let Some(removal) = desktop.removal() {
            actions = actions.child(
                self.desktop_button("remove-desktop", removal, removal.label())
                    .danger(),
            );
        }
        if desktop.state == State::Running {
            if !self.desktop_already_offered() {
                let id = machine.id.clone();
                actions =
                    actions.child(self.button("show-desktop", "Open Desktop", move |_, cx| {
                        cx.emit(MachineEvent::Desktop(id.clone()));
                    }));
            }
        } else if !desktop.needs_admin() && !desktop.busy() {
            let title = match desktop.state {
                State::Outdated => "Set Up Again",
                State::Stopped => "Try Again",
                _ => "Set Up a Desktop",
            };
            actions = actions.child(
                self.desktop_button("setup-desktop", Action::SetUp, title)
                    .primary(),
            );
        }
        section = section.child(actions);
        section
    }

    fn desktop_already_offered(&self) -> bool {
        self.pane
            .data
            .info
            .as_ref()
            .is_some_and(|s| s.features.iter().any(|f| f == "screen-sharing-v1"))
    }

    fn screen(&self, screen: &Screen) -> Div {
        let mut rows = vec![self.line(
            "Status",
            screen.busy.as_ref().unwrap_or(&screen.state).clone(),
        )];
        if let Some(session) = &screen.session {
            rows.push(self.line("Session", session.clone()));
        }
        if let Some(problem) = &screen.problem {
            rows.push(self.warning(crate::ui::sandboxes::safe_line(problem)));
        }
        if screen.failure.is_some() {
            rows.push(self.warning("Screen sharing failed. Check the machine or try again."));
        }
        if !screen.missing.is_empty() {
            rows.push(self.line("Missing packages", screen.missing.join(", ")));
        }
        let mut section = self.section("Screen Sharing", rows);
        let action = match screen.state.as_str() {
            "running" | "waiting" | "stopped" => Action::StopScreen,
            "none" if screen.missing.is_empty() => Action::ShareScreen,
            "none" if screen.sudo.as_deref() == Some("passwordless") => {
                Action::InstallScreenPackages
            }
            "none" => {
                return section
                    .child(self.note("An administrator needs to install the missing packages."));
            }
            _ => return section,
        };
        if screen.busy.is_none() {
            section = section.child(self.actions().child(self.desktop_button(
                "share-screen",
                action,
                action.label(),
            )));
        }
        section
    }

    fn desktop_button(&self, id: &'static str, action: Action, label: &'static str) -> Button {
        self.button(id, label, move |pane, cx| {
            pane.request(Operation::Desktop(action), cx)
        })
    }
}
