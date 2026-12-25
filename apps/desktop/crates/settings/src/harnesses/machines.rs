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
            .map(|machine| self.harness.machine_row(ui, &self.fleet, machine, false))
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
}

impl Harness {
    pub(super) fn shared_accounts(&self) -> bool {
        AccountPage::shares_accounts(&self.id)
    }

    fn waiting_for_sign_in(&self) -> bool {
        self.shared_accounts() && self.auth.as_ref().is_some_and(Auth::needs_sign_in)
    }

    pub(super) fn explain(&self, ui: &Ui, fleet: &Fleet, machine: &Machine, line: Div) -> Div {
        let Some(host) = ui
            .pane
            .client()
            .and_then(|client| ui.pane.harness_routes.destination(client, machine))
        else {
            return line;
        };
        fleet::Service::Harness.explain(
            line,
            ui,
            &host,
            &self.id,
            &self.name,
            fleet
                .harness(machine, &self.id)
                .filter(|r| !awaiting_account(r, self.waiting_for_sign_in())),
        )
    }

    pub(super) fn machine_row(
        &self,
        ui: &Ui,
        fleet: &Fleet,
        machine: &Machine,
        overview: bool,
    ) -> Div {
        let report = fleet.harness(machine, &self.id);
        let host = ui
            .pane
            .client()
            .and_then(|client| ui.pane.harness_routes.destination(client, machine));
        let waiting = self.waiting_for_sign_in();
        let enabled = self.installed() && self.on();
        let status = machine_status(machine.online, host.is_some(), report, enabled, waiting);
        let version = report
            .and_then(|r| r["version"].as_str())
            .filter(|_| machine.online && host.is_some());
        let mut line = ui
            .line(machine.name.clone(), status)
            .when_some(version, |line, value| line.child(ui.note(value.to_owned())));
        if let Some(host) = host {
            line = fleet::Service::Harness.explain(
                line,
                ui,
                &host,
                &self.id,
                &self.name,
                report.filter(|r| !awaiting_account(r, waiting)),
            );
            let page = AccountPage::new(host, &self.id);
            let action = if overview && page.shared() {
                None
            } else if machine.is_current {
                self.current_action()
            } else {
                AccountAction::peer(report, page.shared())
            };
            if let Some(action) = action {
                let (label, open) = action.open(page);
                line = line.child(
                    ui.button(format!("account-{}-{}", self.id, machine.id), label, open)
                        .accessibility_label(format!("{} on {} · {label}", self.name, machine.name))
                        .disabled(ui.busy()),
                );
            }
        } else if machine.online {
            line = line.child(ui.button(
                format!("connect-{}-{}", self.id, machine.id),
                "Machines…",
                Action::go(Page::Tab(SettingsTab::Machines)),
            ));
        }
        row()
            .gap(px(10.))
            .child(icon(IconName::Monitor, 16.).text_color(ui.cx.theme().muted_foreground))
            .child(line.flex_1().min_w_0())
    }
}

fn awaiting_account(report: &Value, waiting: bool) -> bool {
    waiting
        && report["state"] == "signInRequired"
        && report["reason"]
            .as_str()
            .is_none_or(|s| s.trim().is_empty())
}

fn machine_status(
    online: bool,
    connected: bool,
    report: Option<&Value>,
    enabled: bool,
    waiting: bool,
) -> &'static str {
    if !online {
        return "Unreachable";
    }
    if !connected {
        return "Connect through Machines to manage accounts.";
    }
    let Some(row) = report else {
        return "Syncing…";
    };
    match row["state"].as_str() {
        Some("ready") => "Ready",
        Some("installing") => "Installing…",
        Some("uninstalling") => "Removing…",
        Some("disabled") if !enabled => "Off",
        Some("blocked") => "Needs attention",
        Some("notInstalled") if enabled => "Waiting to install",
        Some("notInstalled") => "Not installed",
        Some("signInRequired") if awaiting_account(row, waiting) => "Waiting for sign-in",
        Some("signInRequired") if row["reason"].as_str().is_some_and(|s| !s.trim().is_empty()) => {
            "Couldn’t check sign-in"
        }
        Some("signInRequired") => "Sign in required",
        _ => "Syncing…",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_inactive_uninstalled_harness_is_not_waiting_for_an_installer() {
        let absent = json!({"state":"notInstalled","installed":false});
        assert_eq!(
            machine_status(true, true, Some(&absent), false, false),
            "Not installed"
        );
        assert_eq!(
            machine_status(true, true, Some(&absent), true, false),
            "Waiting to install"
        );
        let active = json!({"state":"installing"});
        assert_eq!(
            machine_status(true, true, Some(&active), false, false),
            "Installing…"
        );
    }

    #[test]
    fn local_availability_and_account_scope_override_ambiguous_sign_in_states() {
        let sign_in = json!({"state":"signInRequired"});
        let status = |online, verified, waiting| {
            machine_status(online, verified, Some(&sign_in), true, waiting)
        };
        assert_eq!(status(false, true, false), "Unreachable");
        assert_eq!(
            status(true, false, false),
            "Connect through Machines to manage accounts."
        );
        assert!(awaiting_account(&sign_in, true));
        assert!(!awaiting_account(&sign_in, false));
        assert!(!awaiting_account(&json!({"state":"blocked"}), true));
        assert_eq!(status(true, true, true), "Waiting for sign-in");
        assert_eq!(status(true, true, false), "Sign in required");
        let error = json!({"state":"signInRequired","reason":"Check failed"});
        assert_eq!(
            machine_status(true, true, Some(&error), true, true),
            "Couldn’t check sign-in"
        );
        let off = json!({"state":"disabled"});
        assert_eq!(machine_status(true, true, Some(&off), false, false), "Off");
        assert_eq!(
            machine_status(true, true, Some(&off), true, false),
            "Syncing…"
        );
        assert_eq!(machine_status(true, true, None, true, false), "Syncing…");
    }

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
