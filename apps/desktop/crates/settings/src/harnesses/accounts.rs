pub(super) mod profiles;
mod shared_profiles;

use super::*;
use sign_in::Target;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Auth {
    state: String,
    accounts: Vec<Account>,
    login_methods: Vec<Method>,
    supports_multiple_accounts: bool,
    notice: Option<Notice>,
}

#[derive(Deserialize)]
struct Notice {
    message: String,
}

#[derive(Clone, Deserialize)]
pub(super) struct Method {
    pub id: String,
    name: String,
    pub kind: String,
    pub description: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Account {
    pub id: String,
    pub harness_id: String,
    label: String,
    email: Option<String>,
    organization_id: Option<String>,
    pub auth_state: String,
    profile_kind: String,
    pub(super) is_active: bool,
    can_login: bool,
    can_logout: bool,
}

fn state_label(state: &str) -> &'static str {
    match state {
        "authenticated" => "Signed in",
        "checking" => "Checking sign-in…",
        "unauthenticated" => "Not signed in",
        "expired" => "Sign-in expired",
        "notRequired" => "Ready",
        "error" => "Couldn’t check sign-in",
        _ => "Sign-in unavailable",
    }
}

impl Account {
    pub fn satisfied(&self) -> bool {
        matches!(self.auth_state.as_str(), "authenticated" | "notRequired")
    }

    fn no_identity(&self) -> bool {
        self.email.is_none() && self.organization_id.is_none() && !self.can_logout
    }

    pub fn is_empty_draft(&self, created: &Self) -> bool {
        self.id == created.id
            && self.harness_id == created.harness_id
            && self.label == created.label
            && self.fresh_draft()
            && created.fresh_draft()
    }

    pub fn fresh_draft(&self) -> bool {
        self.profile_kind == "managed"
            && self.no_identity()
            && matches!(self.auth_state.as_str(), "unauthenticated" | "checking")
    }

    pub fn default_profile(&self) -> bool {
        self.profile_kind == "default"
    }

    pub fn supported_profile(&self) -> bool {
        matches!(self.profile_kind.as_str(), "default" | "managed")
    }

    fn empty_default(&self) -> bool {
        self.profile_kind == "default" && self.auth_state == "unauthenticated" && self.no_identity()
    }

    fn summary(&self) -> String {
        let mut summary = vec![state_label(&self.auth_state)];
        if self.is_active {
            summary.push("Selected");
        }
        if let Some(email) = &self.email
            && email != &self.label
        {
            summary.push(email);
        }
        summary.join(" · ")
    }

    fn rename(host: &Host, api: &AccountApi, title: &'static str, label: String) -> Action {
        let path = api.clone();
        let host = host.clone();
        Action::edit(move || {
            let path = path.clone();
            let host = host.clone();
            Form::new(title, "Save", move |v| {
                Ok(host.save(path.rename(v.text("label"))))
            })
            .field(
                Field::new("label", "Name")
                    .initial(label.clone())
                    .required(),
            )
            .require_complete()
        })
    }

    fn commands(&self, h: &Harness, host: &Host, api: &AccountApi) -> Vec<(String, bool, Action)> {
        let mut commands = vec![];
        if h.id != "grok-build" {
            commands.push((
                "Rename…".into(),
                false,
                Self::rename(host, api, "Rename Account", self.label.clone()),
            ));
        }
        commands.push(("Check Sign-In".into(), false, host.save(api.probe())));
        if self.can_logout {
            let detail = if api.shared_accounts() {
                "This removes the shared sign-in from your machines. Agents using this account will need to sign in again."
            } else {
                "Agents using this account on the selected machine will need to sign in again."
            };
            let logout = host.save(api.logout()).confirm(
                format!("Sign out of {} in {}?", self.label, h.name),
                detail,
                "Sign Out",
            );
            commands.push(("Sign Out…".into(), false, logout));
        }
        if self.profile_kind == "managed" {
            let message = if api.shared_accounts() {
                "This removes the shared account and its saved sign-in from all your machines."
            } else {
                "This deletes the account profile and its saved sign-in on the selected machine."
            };
            let remove = host.save(api.remove()).confirm(
                format!("Remove “{}” from {}?", self.label, h.name),
                message,
                "Remove Account",
            );
            commands.push(("Remove Account…".into(), false, remove));
        }
        commands
    }
}

impl Auth {
    pub async fn load(&mut self, page: &AccountPage, remote: bool) -> Result<()> {
        self.validate_methods()?;
        self.filter_methods(&page.id, remote);
        self.accounts = load_accounts(&page.host, page.account_api()).await?;
        Ok(())
    }

    fn validate_methods(&self) -> Result<()> {
        let mut seen = std::collections::HashSet::new();
        anyhow::ensure!(
            self.login_methods.iter().all(|method| {
                valid_id(&method.id)
                    && seen.insert(&method.id)
                    && matches!(
                        method.kind.as_str(),
                        "browser" | "deviceCode" | "terminal" | "agent" | "apiKey"
                    )
            }),
            "Unexpected login methods"
        );
        Ok(())
    }

    fn filter_methods(&mut self, id: &str, remote: bool) {
        if id == "codex" && remote {
            self.login_methods.retain(|method| method.id != "chatgpt");
            if self.login_methods.is_empty() {
                self.supports_multiple_accounts = false;
            }
        }
    }

    pub fn status(&self) -> &'static str {
        state_label(&self.state)
    }

    pub fn required(&self) -> bool {
        self.state != "notRequired"
    }

    pub fn needs_sign_in(&self) -> bool {
        self.state == "unauthenticated"
            && self.accounts.iter().all(Account::empty_default)
            && (self.supports_multiple_accounts || self.accounts.iter().any(|a| a.can_login))
    }

    pub fn machine_sign_in_needed(&self) -> bool {
        matches!(self.state.as_str(), "unauthenticated" | "expired" | "error")
            && !self.accounts.iter().any(Account::satisfied)
    }

    fn sign_in_account(&self) -> Option<&Account> {
        self.accounts
            .iter()
            .filter(|a| a.can_login && !a.satisfied())
            .min_by_key(|a| (a.empty_default(), !a.is_active))
    }

    pub fn requested_sign_in(&self, h: &Harness, page: &AccountPage) -> Option<Action> {
        if h.id == "codex" && self.login_methods.is_empty() {
            return None;
        }
        let account = self.sign_in_account();
        if account.is_none() && !self.supports_multiple_accounts {
            return None;
        }
        let target = Target::new(h, page, account);
        if self.login_methods.len() <= 1 {
            return Some(target.start(self.login_methods.first()));
        }
        let methods = self.login_methods.clone();
        let title = format!("Sign in to {}", h.name);
        Some(Action::edit(move || {
            let methods = methods.clone();
            let target = target.clone();
            let options = methods
                .iter()
                .map(|m| (m.id.clone(), m.name.clone()))
                .collect();
            Form::new(title.clone(), "Continue", move |v| {
                let method = methods
                    .iter()
                    .find(|m| m.id == v.text("method"))
                    .ok_or_else(|| anyhow::anyhow!("Choose a sign-in method."))?;
                Ok(target.start(Some(method)))
            })
            .field(
                Field::new("method", "Choose how to sign in")
                    .choice(options)
                    .required(),
            )
            .primary(|v| v.optional("method").map(|_| "Continue".into()))
        }))
    }

    pub fn section(&self, ui: &Ui, h: &Harness, page: &AccountPage) -> Div {
        let mut rows = vec![];
        if let Some(notice) = &self.notice {
            rows.push(ui.note(notice.message.clone()));
        }
        let accounts: Vec<_> = self
            .accounts
            .iter()
            .filter(|a| !a.empty_default())
            .collect();
        for account in &accounts {
            rows.push(self.row(ui, h, page, account));
        }
        if accounts.is_empty() {
            if let Some(sign_in) = self.requested_sign_in(h, page) {
                rows.push(
                    ui.line("Not signed in", format!("Sign in to use {}.", h.name))
                        .child(
                            ui.button("sign-in", "Sign In…", sign_in)
                                .primary()
                                .accessibility_label(format!("Sign in to {}", h.name)),
                        ),
                );
            } else {
                rows.push(ui.note(self.status()));
            }
        } else if self.supports_multiple_accounts {
            rows.push(ui.actions().child(self.sign_in_control(ui, h, page, None)));
        }
        let refresh = page.host.save(Call::Post(
            format!("/v1/harnesses/auth/refresh?harnessId={}", segment(&h.id)),
            json!({}),
        ));
        ui.section("Accounts", rows)
            .child(
                ui.actions()
                    .child(ui.button("probe", "Refresh Accounts", refresh)),
            )
    }

    fn sign_in_control(
        &self,
        ui: &Ui,
        h: &Harness,
        page: &AccountPage,
        account: Option<&Account>,
    ) -> gpui::AnyElement {
        let target = Target::new(h, page, account);
        let (id, label, description) = match account {
            Some(a) => (
                format!("login-{}", a.id),
                "Sign In",
                format!("Sign in to {}", a.label),
            ),
            None => (
                "add-account".into(),
                "Add Account",
                format!("Add {} account", h.name),
            ),
        };
        if self.login_methods.len() > 1 {
            let items = self
                .login_methods
                .iter()
                .map(|m| (m.name.clone(), false, target.start(Some(m))))
                .collect();
            return ui.named_menu(id, label, description, items);
        }
        let start = target.start(self.login_methods.first());
        ui.button(id, format!("{label}…"), start)
            .accessibility_label(description)
            .into_any_element()
    }

    fn row(&self, ui: &Ui, h: &Harness, page: &AccountPage, account: &Account) -> Div {
        use gpui_kit_assets::IconName;
        let path = page.account_api().for_member(&account.id);
        let mark = if account.is_active {
            IconName::CircleCheck
        } else {
            IconName::Circle
        };
        let mut row = row().gap(px(10.)).child(icon(mark, 16.)).child(
            ui.line(account.label.clone(), account.summary())
                .flex_1()
                .min_w_0(),
        );
        if account.can_login
            && !account.satisfied()
            && !(h.id == "codex" && self.login_methods.is_empty())
        {
            row = row.child(self.sign_in_control(ui, h, page, Some(account)));
        }
        if !account.is_active && account.satisfied() {
            row = row.child(
                ui.button(
                    format!("activate-{}", account.id),
                    "Use",
                    if page.scope == Scope::ClaudeSetup {
                        page.activate(path.clone())
                    } else {
                        page.host.save(path.activate())
                    },
                )
                .accessibility_label(format!("Use {}", account.label)),
            );
        }
        row.child(ui.named_menu(
            format!("account-{}", account.id),
            "More",
            format!("More account actions for {}", account.label),
            account.commands(h, &page.host, &path),
        ))
    }
}

pub(super) async fn list(host: &Host, id: &str) -> Result<Vec<Account>> {
    load_accounts(host, AccountApi::new(id)).await
}

async fn load_accounts(host: &Host, api: AccountApi) -> Result<Vec<Account>> {
    let accounts: Vec<Account> = host.send(api.list()).await?;
    let mut seen = std::collections::HashSet::new();
    anyhow::ensure!(
        accounts
            .iter()
            .all(|account| api.accepts(account) && seen.insert(&account.id)),
        "Unexpected account list"
    );
    Ok(accounts)
}

#[cfg(test)]
mod tests;
