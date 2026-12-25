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
        if let Some(desktop) = &detail.desktop
            && !self.pane.changed_key(machine)
        {
            body = body.child(self.desktop(desktop, machine));
            if let Some(screen) = &desktop.screen {
                body = body.child(self.screen(screen, desktop.busy()));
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
        let mut rows = vec![
            row()
                .gap(px(8.))
                .when(desktop.busy.is_some(), |line| {
                    line.child(Spinner::new().small())
                })
                .child(self.pair(
                    safe_line(desktop.description()),
                    format!("{} · {}", desktop.account, desktop.system),
                )),
        ];
        if let Some(display) = desktop.display {
            rows.push(self.line("Display", format!(":{display}")));
        }
        if desktop.unit_owned_by_another {
            rows.push(self.note("Another Codevisor server owns the desktop service. Check its setup before restarting this desktop."));
        }
        if let Some(old) = &desktop.old_desktop {
            rows.push(self.line("Older desktop", old.units.join(", ")));
        }
        if !desktop.missing.is_empty() {
            rows.push(self.line("Missing packages", desktop.missing.join(", ")));
        }
        if let Some(problem) = &desktop.problem {
            rows.push(self.warning(safe_line(problem)));
        }
        if desktop.failure.is_some() {
            rows.push(self.warning("Desktop setup failed. Check the machine or try again."));
        }
        if let Some(log) = &desktop.log_hint
            && (desktop.failure.is_some() || desktop.state == State::Stopped)
        {
            rows.push(self.line("Logs", safe_line(log)));
        }
        if desktop.needs_admin() {
            rows.push(self.note("An administrator needs to run this command on the machine."));
            let command = desktop
                .setup_command
                .as_deref()
                .filter(|cmd| !cmd.is_empty() && safe_line(cmd) == *cmd)
                .unwrap_or("codevisor desktop setup")
                .to_owned();
            rows.push(
                row()
                    .gap(px(8.))
                    .child(
                        div()
                            .min_w_0()
                            .flex_1()
                            .font_family(self.cx.theme().mono_font_family.clone())
                            .child(command.clone()),
                    )
                    .child(self.icon_button(
                        "copy-setup",
                        IconName::Copy,
                        "Copy desktop setup command",
                        move |pane, cx| {
                            cx.write_to_clipboard(gpui::ClipboardItem::new_string(command.clone()));
                            pane.message = Some("Setup command copied.".into());
                            cx.notify();
                        },
                    )),
            );
        }
        if let Some(starts) = desktop.starts_at_boot
            && desktop.state == State::Running
        {
            rows.push(self.line("Starts at boot", if starts { "Yes" } else { "No" }));
        }
        if let Some(hint) = &desktop.start_at_boot_hint {
            rows.push(self.line("Enable at boot", safe_line(hint)));
        }
        let mut section = self.section("Desktop", rows);
        let mut actions = self.actions();
        if let Some(removal) = desktop.removal() {
            actions = actions.child(
                self.desktop_button("remove-desktop", removal, removal.label())
                    .danger(),
            );
        }
        if desktop.state == State::Running && !self.desktop_already_offered() && !desktop.busy() {
            let id = machine.id.clone();
            actions =
                actions.child(
                    self.button("show-desktop", "Open Desktop", move |pane, cx| {
                        pane.open_remote(&id, crate::RemoteDestination::Desktop, cx);
                    }),
                );
        } else if desktop.state != State::Running
            && !desktop.needs_admin()
            && !desktop.busy()
            && !desktop.unit_owned_by_another
        {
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

    fn screen(&self, screen: &Screen, busy: bool) -> Div {
        let mut rows = vec![self.line("Status", safe_line(screen.description()))];
        if let Some(session) = &screen.session {
            rows.push(self.line("Session", session.clone()));
        }
        if let Some(display) = &screen.display {
            rows.push(self.line("Display", display.clone()));
        }
        if let Some(problem) = &screen.problem {
            rows.push(self.warning(safe_line(problem)));
        }
        if screen.failure.is_some() {
            rows.push(self.warning("Screen sharing failed. Check the machine or try again."));
        }
        if !screen.missing.is_empty() {
            rows.push(self.line("Missing packages", screen.missing.join(", ")));
        }
        let mut section = self.section("Screen Sharing", rows);
        if let Some(reason) = screen.unavailable() {
            return section.child(self.note(reason));
        }
        if let Some(action) = screen.action()
            && !busy
        {
            section = section.child(self.actions().child(self.desktop_button(
                "share-screen",
                action,
                action.label(),
            )));
        }
        section
    }

    fn desktop_button(
        &self,
        id: &'static str,
        action: Action,
        label: &'static str,
    ) -> ActionButton {
        self.button(id, label, move |pane, cx| {
            pane.request(Operation::Desktop(action), cx)
        })
    }
}
