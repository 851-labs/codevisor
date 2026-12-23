use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Auth {
    state: String,
    accounts: Vec<Account>,
    #[serde(skip)]
    unavailable: bool,
    login_methods: Vec<Method>,
    supports_multiple_accounts: bool,
    notice: Option<Notice>,
}
#[derive(Deserialize)]
struct Notice {
    message: String,
}
#[derive(Deserialize)]
struct Method {
    id: String,
    name: String,
    kind: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Account {
    id: String,
    label: String,
    email: Option<String>,
    auth_state: String,
    profile_kind: String,
    is_active: bool,
    can_login: bool,
    can_logout: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Flow {
    id: String,
    kind: String,
    url: Option<String>,
    verification_url: Option<String>,
    user_code: Option<String>,
    terminal_id: Option<String>,
    terminal_key: Option<String>,
}

fn state_label(state: &str) -> &'static str {
    match state {
        "authenticated" => "Signed in",
        "checking" => "Checking…",
        "unauthenticated" => "Sign in required",
        "expired" => "Sign-in expired",
        "notRequired" => "Ready",
        "error" => "Authentication failed",
        _ => "Unavailable",
    }
}

impl Auth {
    pub async fn load(&mut self, id: &str, client: &Client) {
        match AccountApi::new(id).list().send(client).await {
            Ok(accounts) => self.accounts = accounts,
            Err(_) => self.unavailable = true,
        }
    }

    pub fn status(&self) -> &'static str {
        state_label(&self.state)
    }

    pub fn section(&self, ui: &Ui, h: &Harness) -> Div {
        if self.unavailable {
            return ui.section(
                "Accounts",
                vec![
                    ui.line(
                        "Couldn’t load accounts",
                        "Make sure this harness is available on the connected machine.",
                    )
                    .child(ui.button(
                        "retry-accounts",
                        "Retry",
                        Action::new(SettingsPane::refresh),
                    )),
                ],
            );
        }
        let path = AccountApi::new(&h.id);
        let mut rows = vec![];
        if let Some(notice) = &self.notice {
            rows.push(ui.note(notice.message.clone()));
        }
        for account in &self.accounts {
            rows.push(self.row(ui, h, account));
        }
        if h.id != "grok-build"
            && (self.supports_multiple_accounts
                || self.accounts.is_empty() && !self.login_methods.is_empty())
        {
            let add = Action::edit(move || {
                let path = path.clone();
                Form::new("Add Account", "Add", move |v| {
                    Ok(path.create(v.optional("label")).save())
                })
                .field(Field::new("label", "Account name").hint("Optional"))
            });
            rows.push(
                ui.actions()
                    .child(ui.button("add-account", "Add Account…", add)),
            );
        }
        if h.id == "pi" && self.accounts.is_empty() {
            rows.push(ui.link(
                "pi-providers",
                "Providers",
                "",
                Action::go(Page::Providers(h.id.clone(), String::new())),
            ));
        }
        if rows.is_empty() {
            rows.push(ui.note(self.status()));
        }
        let refresh = Call::Post(
            format!("/v1/harnesses/auth/refresh?harnessId={}", segment(&h.id)),
            json!({}),
        )
        .save();
        ui.section("Accounts", rows)
            .child(
                ui.actions()
                    .child(ui.button("probe", "Refresh Accounts", refresh)),
            )
    }

    fn row(&self, ui: &Ui, h: &Harness, account: &Account) -> Div {
        let path = AccountApi::member(&h.id, &account.id);
        let mut commands = vec![];
        let label = account.label.clone();
        let rename_path = path.clone();
        let rename = Action::edit(move || {
            let target = rename_path.clone();
            Form::new("Rename Account", "Save", move |v| {
                Ok(target.rename(v.text("label")).save())
            })
            .field(
                Field::new("label", "Name")
                    .initial(label.clone())
                    .required(),
            )
        });
        if h.id != "grok-build" {
            commands.push(("Rename…".into(), false, rename));
        }
        commands.push(("Check Sign-In".into(), false, path.probe().save()));
        if !account.is_active && account.auth_state == "authenticated" {
            commands.push(("Set Active".into(), false, path.activate().save()));
        }
        if account.can_logout {
            let logout = path.logout().save().confirm(
                format!("Sign out of {}?", account.label),
                "Agents using this account will need to sign in again.",
                "Sign Out",
            );
            commands.push(("Sign Out…".into(), false, logout));
        }
        if account.profile_kind == "managed" {
            let remove=path.remove().save().confirm(format!("Remove {}?",account.label),
                "This removes the account and its saved sign-in. Synced accounts may be affected on other machines.","Remove Account");
            commands.push(("Remove Account…".into(), false, remove));
        }
        let mut summary = vec![state_label(&account.auth_state)];
        if account.is_active {
            summary.push("Active");
        }
        if let Some(email) = &account.email
            && email != &account.label
        {
            summary.push(email);
        }
        let mut row = ui.line(account.label.clone(), summary.join(" · "));
        if matches!(h.id.as_str(), "opencode" | "pi") {
            row = row.child(ui.button(
                format!("providers-{}", account.id),
                "Providers…",
                Action::go(Page::Providers(h.id.clone(), account.id.clone())),
            ));
        } else if account.can_login {
            let actions: Vec<_> = self
                .login_methods
                .iter()
                .map(|m| (m.name.clone(), false, m.start(path.clone())))
                .collect();
            let id = format!("login-{}", account.id);
            if actions.len() > 1 {
                row = row.child(ui.menu(id, "Sign In", actions));
            } else {
                let action = actions
                    .into_iter()
                    .next()
                    .map(|(_, _, a)| a)
                    .unwrap_or_else(|| login(path, json!({})));
                row = row.child(ui.button(id, "Sign In…", action));
            }
        }
        row.child(ui.menu(format!("account-{}", account.id), "More", commands))
    }
}

impl Method {
    fn start(&self, path: AccountApi) -> Action {
        let method = self.id.clone();
        if self.kind != "apiKey" {
            return login(path, json!({"methodId":method}));
        }
        Action::edit(move || {
            let path = path.clone();
            let method = method.clone();
            Form::new("Sign In", "Sign In", move |v| {
                Ok(login(
                    path.clone(),
                    json!({"methodId":method,"apiKey":v.text("key")}),
                ))
            })
            .field(Field::new("key", "API key").secret().required())
        })
    }
}

fn login(path: AccountApi, body: Value) -> Action {
    path.login(body)
        .then(move |pane, flow: Flow, cx| flow.present(path.clone(), pane, cx))
}

fn finish(path: &AccountApi, pane: &mut SettingsPane, cx: &mut Context<SettingsPane>) {
    pane.form = None;
    let client = pane.client.clone();
    let activate = path.activate();
    pane.run(
        cx,
        async move { Ok(activate.send::<Value>(&client).await.is_ok()) },
        |pane, active, cx| {
            pane.saved(cx);
            if !active {
                pane.message = Some("Signed in. Select the account to make it active.".into());
            }
        },
    );
}

fn check(path: AccountApi) -> Action {
    path.probe().then(move |pane, account: Account, cx| {
        if matches!(account.auth_state.as_str(), "authenticated" | "notRequired") {
            finish(&path, pane, cx);
        } else {
            pane.error = Some(state_label(&account.auth_state).into());
        }
    })
}

impl Flow {
    fn present(self, path: AccountApi, pane: &mut SettingsPane, cx: &mut Context<SettingsPane>) {
        if self.kind == "complete" {
            finish(&path, pane, cx);
            return;
        }
        let cancel = path.cancel(&self.id);
        let mut form = if self.kind == "pasteCode" {
            let id = self.id;
            let account = path.clone();
            Form::new("Sign In", "Continue", move |v| {
                let account = account.clone();
                Ok(account
                    .answer(&id, v.text("code"))
                    .then(move |pane, flow: Flow, cx| flow.present(account.clone(), pane, cx)))
            })
            .field(Field::new("code", "Authorization code").secret().required())
        } else {
            let account = path.clone();
            Form::new("Sign In", "Check Sign-In", move |_| {
                Ok(check(account.clone()))
            })
        };
        let note = if let Some(code) = self.user_code {
            format!("Enter this code on the verification page: {code}")
        } else if self.kind == "terminal" {
            "Complete sign-in in the terminal.".into()
        } else {
            "Complete sign-in in your browser.".into()
        };
        form = form.note(note).cancel(cancel);
        if let Some(url) = self.url.or(self.verification_url) {
            let open = Action::link(url);
            form = form.extra("Open in Browser", open.clone());
            if self.kind != "deviceCode" {
                open.invoke(pane, cx);
            }
        }
        if let Some(key) = self.terminal_key.or(self.terminal_id) {
            form = form.extra("Open Terminal", Action::event(SettingsEvent::Terminal(key)));
        }
        let request = path.probe();
        let client = pane.client.clone();
        form.poll = Some(desktop_ui::run(
            cx,
            async move {
                for _ in 0..300 {
                    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                    if let Ok(account) = request.send::<Account>(&client).await {
                        match account.auth_state.as_str() {
                            "authenticated" | "notRequired" => return Ok(true),
                            "error" => return Ok(false),
                            _ => (),
                        }
                    }
                }
                Ok(false)
            },
            move |pane, result, cx| {
                if pane.saving {
                    return;
                }
                if result.unwrap_or(false) {
                    finish(&path, pane, cx);
                } else {
                    pane.error =
                        Some("Couldn’t verify sign-in. Check again or cancel and retry.".into());
                }
            },
        ));
        pane.edit(form, cx);
    }
}
