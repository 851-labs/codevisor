use super::*;
use fleet::Machine;
use gpui_kit_assets::IconName;

#[derive(Debug, PartialEq, Eq)]
enum AccountAction {
    Manage,
    SignIn,
}

impl AccountAction {
    fn open(self, page: AccountPage) -> (&'static str, Action) {
        match self {
            Self::SignIn => ("Sign In…", page.sign_in()),
            Self::Manage => ("Accounts…", page.open()),
        }
    }

    fn peer(report: Option<&Value>, shared: bool) -> Option<Self> {
        let Some(report) = report else {
            return Some(Self::Manage);
        };
        if shared {
            return Some(Self::Manage);
        }
        let state = report["state"].as_str();
        if report["authRequired"] == false
            || report["installed"] == false
            || matches!(state, Some("notInstalled" | "installing" | "uninstalling"))
        {
            return None;
        }
        if state == Some("signInRequired")
            || (state == Some("blocked") && report["needsSignIn"] == true)
        {
            return Some(Self::SignIn);
        }
        Some(Self::Manage)
    }
}

impl Harness {
    pub(super) fn current_accounts(&self, ui: &Ui) -> Option<(&'static str, Action)> {
        let host = ui.pane.current_host()?;
        Some(
            self.current_action()?
                .open(AccountPage::new(host, &self.id)),
        )
    }

    fn current_action(&self) -> Option<AccountAction> {
        if self.id == "devin" {
            return Some(AccountAction::Manage);
        }
        if !self.ready() || self.busy() || !self.supports_accounts() {
            return None;
        }
        if self.on() && self.auth.as_ref().is_some_and(Auth::needs_sign_in) {
            return Some(AccountAction::SignIn);
        }
        Some(AccountAction::Manage)
    }
}

impl Detail {
    pub(super) fn machines(&self, ui: &Ui) -> Div {
        let mut rows = self
            .fleet
            .machines
            .iter()
            .map(|machine| self.machine_row(ui, machine))
            .collect::<Vec<_>>();
        if rows.is_empty() {
            let mut row = ui.line("Connected machine", self.harness.status());
            if let Some((label, open)) = self.harness.current_accounts(ui) {
                row = row.child(ui.button("current-accounts", label, open));
            } else if ui.pane.current_host().is_none() {
                row = row.child(ui.button(
                    "connect-accounts",
                    "Machines…",
                    Action::go(Page::Tab(SettingsTab::Machines)),
                ));
            }
            rows.push(row);
        }
        ui.section("Machines", rows)
    }

    fn machine_row(&self, ui: &Ui, machine: &Machine) -> Div {
        let report = self.fleet.harness(machine, &self.harness.id);
        let host = ui
            .pane
            .client()
            .and_then(|client| ui.pane.harness_routes.destination(client, machine));
        let status = self.machine_status(machine, report, host.is_some());
        let version = report.and_then(|r| r["version"].as_str());
        let mut line = ui
            .line(machine.name.clone(), status)
            .when_some(version, |line, value| line.child(ui.note(value.to_owned())));
        if let Some(host) = host {
            let page = AccountPage::new(host, &self.harness.id);
            let action = if machine.is_current {
                self.harness.current_action()
            } else {
                AccountAction::peer(report, page.shared())
            };
            if let Some(action) = action {
                let (label, open) = action.open(page);
                line = line.child(
                    ui.button(format!("machine-{}", machine.id), label, open)
                        .accessibility_label(format!(
                            "{} on {} · {label}",
                            self.harness.name, machine.name
                        ))
                        .disabled(ui.busy()),
                );
            }
        } else if machine.online {
            line = line.child(ui.button(
                format!("connect-{}", machine.id),
                "Machines…",
                Action::go(Page::Tab(SettingsTab::Machines)),
            ));
        }
        row()
            .gap(px(10.))
            .child(icon(IconName::Monitor, 16.).text_color(ui.cx.theme().muted_foreground))
            .child(line.flex_1().min_w_0())
    }

    fn machine_status(
        &self,
        machine: &Machine,
        report: Option<&Value>,
        connected: bool,
    ) -> &'static str {
        if !machine.online {
            return "Offline";
        }
        if !connected {
            return "Connect and verify this machine to manage accounts.";
        }
        if machine.is_current {
            return "Connected machine";
        }
        match report.and_then(|r| r["state"].as_str()) {
            Some("ready") => "Ready",
            Some("installing") => "Installing…",
            Some("uninstalling") => "Uninstalling…",
            Some("disabled") if !self.harness.on() => "Off",
            Some("blocked") => "Couldn’t sync this harness",
            Some("notInstalled") => "Not installed",
            Some("signInRequired") => "Sign in required",
            _ => "Connected",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_machine_specific_sign_ins_can_start_from_peer_readiness() {
        let action = |report: Value| AccountAction::peer(Some(&report), false);
        let required = json!({"state":"signInRequired","installed":true});
        assert_eq!(
            AccountAction::peer(Some(&required), true),
            Some(AccountAction::Manage)
        );
        assert_eq!(action(required), Some(AccountAction::SignIn));
        assert_eq!(
            action(json!({"state":"blocked","needsSignIn":true})),
            Some(AccountAction::SignIn)
        );
        assert_eq!(
            action(json!({"state":"ready"})),
            Some(AccountAction::Manage)
        );
        assert_eq!(
            AccountAction::peer(None, false),
            Some(AccountAction::Manage)
        );
        assert_eq!(action(json!({"state":"ready","authRequired":false})), None);
        assert_eq!(
            action(json!({"state":"blocked","needsSignIn":true,"installed":false})),
            None
        );
        assert_eq!(action(json!({"state":"installing"})), None);
    }
}
