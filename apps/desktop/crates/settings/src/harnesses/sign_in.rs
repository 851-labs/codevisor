use super::*;
use accounts::{Account, Method};

#[derive(Clone)]
pub(super) struct Target {
    page: AccountPage,
    name: String,
    account_id: Option<String>,
}

#[derive(Clone)]
struct Login {
    page: AccountPage,
    account: AccountApi,
    name: String,
    draft: Option<Account>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Flow {
    id: String,
    account_id: String,
    #[serde(flatten)]
    step: Step,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Step {
    Browser {
        url: String,
    },
    DeviceCode {
        verification_url: String,
        user_code: String,
    },
    PasteCode {
        url: String,
    },
    Terminal {
        terminal_id: String,
        terminal_key: Option<String>,
    },
    Complete,
}

impl Target {
    pub fn new(harness: &Harness, page: &AccountPage, account: Option<&Account>) -> Self {
        Self {
            page: page.clone(),
            name: harness.name.clone(),
            account_id: account.map(|a| a.id.clone()),
        }
    }

    pub fn start(&self, method: Option<&Method>) -> Action {
        let Some(method) = method else {
            return self.login(json!({}));
        };
        if method.kind != "apiKey" {
            return self.login(json!({"methodId":method.id}));
        }
        let target = self.clone();
        let id = method.id.clone();
        let note = method.description.clone().unwrap_or_default();
        let destination = if self.page.account_api().shared_accounts() {
            format!(
                "This saves a shared sign-in through {}.",
                self.page.host.name
            )
        } else {
            format!("This saves the key on {}.", self.page.host.name)
        };
        Action::edit(move || {
            let target = target.clone();
            let id = id.clone();
            Form::new(
                format!("Sign in to {}", target.name),
                "Continue",
                move |v| Ok(target.login(json!({"methodId":id,"apiKey":credentials::api_key(v)?}))),
            )
            .note(format!("{destination}\n{note}").trim().to_owned())
            .field(credentials::key_field())
            .require_complete()
        })
    }

    fn login(&self, body: Value) -> Action {
        let target = self.clone();
        Action::new(move |pane, cx| {
            if !target.page.current_in(pane) {
                return;
            }
            let target = target.clone();
            let body = body.clone();
            pane.run(
                cx,
                async move {
                    let login = target.prepare().await?;
                    let api_key = body.get("apiKey").is_some();
                    match login
                        .page
                        .host
                        .send::<Flow>(login.account.login(body))
                        .await
                    {
                        Ok(flow) => {
                            anyhow::ensure!(
                                valid_id(&flow.id)
                                    && login.account.matches_flow(&flow.account_id, api_key),
                                "Unexpected sign-in response"
                            );
                            Ok((login, flow))
                        }
                        Err(error) => {
                            login.discard_draft().await?;
                            Err(error)
                        }
                    }
                },
                |pane, (login, flow), cx| login.present(flow, pane, cx),
            );
        })
    }

    async fn prepare(self) -> Result<Login> {
        let (account, draft) = if let Some(id) = self.account_id {
            (self.page.account_api().for_member(&id), None)
        } else {
            let api = self.page.account_api();
            let created: Account = self.page.host.send(api.create(None)).await?;
            anyhow::ensure!(
                api.accepts(&created) && created.fresh_draft(),
                "Unexpected sign-in draft"
            );
            let account = api.for_member(&created.id);
            (account, Some(created))
        };
        Ok(Login {
            page: self.page,
            account,
            name: self.name,
            draft,
        })
    }
}

impl Login {
    async fn discard_draft(&self) -> Result<()> {
        let Some(created) = &self.draft else {
            return Ok(());
        };
        let current: Account = self.page.host.send(self.account.probe()).await?;
        if self.account.accepts(&current) && current.is_empty_draft(created) {
            self.page.host.send::<Value>(self.account.remove()).await?;
        }
        Ok(())
    }

    fn present(self, flow: Flow, pane: &mut SettingsPane, cx: &mut Context<SettingsPane>) {
        if !self.page.current_in(pane) {
            return;
        }
        let mut open = None;
        let mut form = match flow.step {
            Step::Complete => return self.finish(pane, cx),
            Step::PasteCode { url } => {
                let browser = Action::link(url);
                open = Some(browser.clone());
                self.code_form(flow.id.clone(), flow.account_id)
                    .note("Approve the request in your browser, then paste the code it shows you.")
                    .extra("Open Browser", browser)
            }
            Step::Browser { url } => {
                let browser = Action::link(url);
                open = Some(browser.clone());
                self.wait_form()
                    .note("Complete sign-in in your browser. Codevisor will check automatically.")
                    .extra("Open Browser", browser)
            }
            Step::DeviceCode {
                verification_url,
                user_code,
            } => self
                .wait_form()
                .note("Copy this code, then open the sign-in page in your browser.")
                .field(Field::new("device", "Verification code").info(user_code.clone()))
                .extra("Copy Code", Action::copy(user_code, "Code copied."))
                .extra("Open Browser", Action::link(verification_url)),
            Step::Terminal { .. } if !self.page.host.current() => self.wait_form().note(format!(
                "Complete sign-in in the terminal on {}.",
                self.page.host.name
            )),
            Step::Terminal {
                terminal_id,
                terminal_key,
            } => self
                .wait_form()
                .note("Complete sign-in in the terminal.")
                .extra(
                    "Open Terminal",
                    Action::event(SettingsEvent::Terminal(
                        desktop_core::HarnessTerminal::SignIn {
                            key: terminal_key,
                            terminal_id,
                        },
                    )),
                ),
        };
        let cancel = self.account.cancel(&flow.id);
        let login = self.clone();
        form = form.cancel(async move {
            login.page.host.send::<Value>(cancel).await?;
            login.discard_draft().await
        });
        form.poll = Some(self.page.host.clone().watch(
            self.account.probe(),
            cx,
            |account: &Account| account.satisfied() || account.auth_state == "error",
            move |pane, account, cx| self.checked(account, pane, cx),
        ));
        pane.edit(form, cx);
        if let Some(open) = open {
            open.invoke(pane, cx);
        }
    }

    fn code_form(&self, id: String, account_id: String) -> Form {
        let login = self.clone();
        Form::new(format!("Sign in to {}", self.name), "Continue", move |v| {
            let login = login.clone();
            let call = login.account.answer(&id, v.text("code"));
            let expected = (id.clone(), account_id.clone());
            let host = login.page.host.clone();
            Ok(host.then(call, move |pane, flow: Flow, cx| {
                if flow.id != expected.0 || flow.account_id != expected.1 {
                    pane.error = Some(
                        "The response didn’t match this sign-in. Cancel and try again.".into(),
                    );
                    return;
                }
                login.clone().present(flow, pane, cx);
            }))
        })
        .field(
            Field::new("code", "Code")
                .hint("Paste code")
                .secret()
                .required(),
        )
        .primary(|v| v.optional("code").map(|_| "Continue".into()))
    }

    fn wait_form(&self) -> Form {
        let login = self.clone();
        Form::new(
            format!("Sign in to {}", self.name),
            "Check Sign-In",
            move |_| {
                let login = login.clone();
                let host = login.page.host.clone();
                Ok(host.then(login.account.probe(), move |pane, account, cx| {
                    login.checked(account, pane, cx)
                }))
            },
        )
    }

    fn checked(&self, account: Account, pane: &mut SettingsPane, cx: &mut Context<SettingsPane>) {
        if !self.page.current_in(pane) || !self.account.accepts(&account) {
            pane.error =
                Some("The response didn’t match this account. Cancel and try again.".into());
            return;
        }
        if account.satisfied() {
            self.finish(pane, cx);
        } else if account.auth_state == "error" {
            let Some(cancel) = pane.form.as_mut().and_then(|form| form.cancel.take()) else {
                return;
            };
            pane.run(cx, async move { Ok(cancel.await.is_ok()) }, |pane, canceled, cx| {
                pane.saved(cx);
                pane.error = Some(if canceled {
                    "Couldn’t verify sign-in. Start again."
                } else {
                    "Couldn’t verify sign-in or cancel the attempt. Check the account before retrying."
                }.into());
            });
        } else {
            pane.message = Some("Waiting for sign-in…".into());
        }
    }

    fn finish(&self, pane: &mut SettingsPane, cx: &mut Context<SettingsPane>) {
        pane.form = None;
        pane.focus_pending = true;
        pane.scroll = gpui::ScrollHandle::new();
        self.page.activate(self.account.clone()).invoke(pane, cx);
    }
}

impl AccountPage {
    pub(super) fn activate(&self, account: AccountApi) -> Action {
        let page = self.clone();
        Action::new(move |pane, cx| {
            if !page.current_in(pane) {
                return;
            }
            let page = page.clone();
            let host = page.host.clone();
            let setup = page.scope == Scope::ClaudeSetup;
            let account = account.clone();
            pane.run(
                cx,
                async move {
                    let call = account.activate();
                    if setup {
                        Ok(host
                            .send::<Vec<Account>>(call)
                            .await
                            .is_ok_and(|rows| account.confirms_activation(&rows)))
                    } else {
                        Ok(host.send::<Value>(call).await.is_ok())
                    }
                },
                move |pane, active, cx| {
                    if !page.current_in(pane) {
                        return;
                    }
                    if active && setup {
                        pane.changed(cx);
                        pane.dismiss(cx);
                        return;
                    }
                    pane.saved(cx);
                    if !active {
                        pane.message = Some(
                            "Sign-in finished. Check the account and choose Use to make it active."
                                .into(),
                        );
                    }
                },
            );
        })
    }
}
