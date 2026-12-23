use super::*;
use config::ConfigField;

#[derive(Clone, Deserialize)]
pub(super) struct Spec {
    label: String,
    fields: Vec<ConfigField>,
    oauth: Option<Value>,
    guide: Option<Value>,
}

#[derive(Deserialize)]
struct Roster {
    accounts: Vec<Account>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    id: String,
    label: Option<String>,
    identity: Option<String>,
    status: String,
    values: Value,
    secrets_set: Vec<String>,
    method: String,
    #[serde(default)]
    github_installations: Vec<Installation>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Installation {
    login: String,
    repository_selection: String,
    suspended: bool,
}

#[derive(Deserialize)]
struct Guide {
    summary: String,
    steps: Vec<Step>,
}
#[derive(Deserialize)]
struct Step {
    title: String,
    detail: String,
    hint: Option<String>,
    link: Option<Link>,
}
#[derive(Deserialize)]
struct Link {
    title: String,
    url: String,
}

pub(super) struct Accounts {
    spec: Option<Spec>,
    roster: Option<Roster>,
}

fn path(id: &str) -> String {
    format!("/v1/plugins/{}/accounts", segment(id))
}

pub(super) async fn load(client: &Client, server: &Server) -> Option<Accounts> {
    let id = server.catalog_id.as_ref()?;
    let entry = client.get::<catalog::Entry>(&catalog::path(id)).await;
    let spec = match entry {
        Ok(entry) => Some(entry.accounts?),
        Err(_) => None,
    };
    let roster = client.get(&path(&server.id)).await.ok();
    Some(Accounts { spec, roster })
}

impl Accounts {
    pub fn section(&self, ui: &Ui, server: &Server) -> Div {
        let (Some(spec), Some(roster)) = (&self.spec, &self.roster) else {
            return ui.section(
                "Accounts",
                vec![ui.line("Couldn’t load accounts", "").child(ui.button(
                    "retry",
                    "Retry",
                    Action::new(SettingsPane::refresh),
                ))],
            );
        };
        let path = path(&server.id);
        let mut rows = vec![];
        for account in &roster.accounts {
            let label = account
                .label
                .as_ref()
                .or(account.identity.as_ref())
                .unwrap_or(&spec.label);
            let status = if account.status == "reauthorize" {
                "Sign in again"
            } else {
                "Connected"
            };
            let remove = Call::Delete(format!("{path}/{}", segment(&account.id)))
                .save()
                .confirm(
                    format!("Remove “{label}”?"),
                    "Automations and chats using this account will lose access.",
                    "Remove Account",
                );
            let mut row = ui.line(label.clone(), status);
            if account.method != "mcpOAuth" {
                row = row.child(ui.button(
                    format!("edit-{}", account.id),
                    if account.method == "oauth2" {
                        "Sign In…"
                    } else {
                        "Edit…"
                    },
                    spec.edit(path.clone(), Some(account.clone())),
                ));
            }
            rows.push(row.child(ui.button(format!("remove-{}", account.id), "Remove…", remove)));
            for install in &account.github_installations {
                let detail = if install.suspended {
                    "Suspended".into()
                } else {
                    format!("Repositories · {}", install.repository_selection)
                };
                rows.push(ui.line(install.login.clone(), detail));
            }
        }
        rows.push(ui.actions().child(ui.button(
            "add-account",
            spec.label.clone(),
            spec.edit(path, None),
        )));
        ui.section("Accounts", rows)
    }
}

impl Spec {
    fn edit(&self, path: String, account: Option<Account>) -> Action {
        let spec = self.clone();
        if self.guide.is_some() && account.is_none() {
            return Action::new(move |pane, cx| {
                let id = uuid::Uuid::new_v4().to_string();
                let target = format!("{path}/{id}/guide");
                let path = path.clone();
                let spec = spec.clone();
                Call::Get(target)
                    .then(move |pane, guide: Guide, cx| {
                        let mut form = spec.form(path.clone(), None, Some(id.clone()));
                        let mut note = guide.summary;
                        for (index, step) in guide.steps.into_iter().enumerate() {
                            note.push_str(&format!(
                                "\n\n{}. {}\n{}",
                                index + 1,
                                step.title,
                                step.detail
                            ));
                            if let Some(hint) = step.hint {
                                note.push_str(&format!("\n{hint}"));
                            }
                            if let Some(link) = step.link {
                                form = form.extra(link.title, Action::link(link.url));
                            }
                        }
                        pane.edit(form.note(note), cx);
                    })
                    .invoke(pane, cx);
            });
        }
        if self.oauth.is_some() && self.fields.is_empty() {
            let mut body = json!({});
            if let Some(account) = account {
                body["accountId"] = json!(account.id);
            }
            return oauth(Call::Post(format!("{path}/oauth/start"), body));
        }
        Action::edit(move || spec.form(path.clone(), account.as_ref(), None))
    }

    fn form(&self, path: String, account: Option<&Account>, new_id: Option<String>) -> Form {
        let config = self.fields.clone();
        let existing = account.map(|a| a.id.clone());
        let sign_in = self.oauth.is_some();
        let title = if existing.is_some() {
            "Edit Account".into()
        } else {
            self.label.clone()
        };
        let form = Form::new(title, if sign_in { "Sign In" } else { "Save" }, move |v| {
            let mut body = json!({"values":config::submitted(&config,v)?});
            if let Some(label) = v.optional("label") {
                body["label"] = json!(label);
            }
            if sign_in {
                if let Some(id) = &existing {
                    body["accountId"] = json!(id);
                }
                return Ok(oauth(Call::Post(format!("{path}/oauth/start"), body)));
            }
            if let Some(id) = &existing {
                return Ok(Call::Put(format!("{path}/{}", segment(id)), body).save());
            }
            if let Some(id) = &new_id {
                body["id"] = json!(id);
            }
            Ok(Call::Post(path.clone(), body).save())
        })
        .field(
            Field::new("label", "Name")
                .initial(account.and_then(|a| a.label.clone()).unwrap_or_default())
                .hint("Optional"),
        );
        config::fields(
            form,
            &self.fields,
            account.map_or(&Value::Null, |a| &a.values),
            account.map_or(&[], |a| a.secrets_set.as_slice()),
        )
    }
}
