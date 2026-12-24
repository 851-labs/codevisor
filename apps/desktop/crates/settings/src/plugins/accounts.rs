mod guide;
mod removal;

use super::*;
use config::ConfigField;
use gpui_component::menu::ContextMenuExt;

#[derive(Clone, Deserialize, PartialEq)]
pub(super) struct Spec {
    label: String,
    noun: Option<String>,
    fields: Vec<ConfigField>,
    oauth: Option<OAuth>,
    guide: Option<GuideSummary>,
}

#[derive(Clone, Deserialize, PartialEq)]
struct OAuth {
    provider: String,
}

#[derive(Clone, Deserialize, PartialEq)]
struct GuideSummary {
    title: String,
    summary: String,
    #[serde(default)]
    steps: Vec<StepSummary>,
}

#[derive(Clone, Deserialize, PartialEq)]
struct StepSummary {
    title: String,
}

#[derive(Deserialize)]
struct Roster {
    accounts: Vec<Account>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Account {
    id: String,
    plugin: String,
    label: Option<String>,
    identity: Option<String>,
    status: String,
    values: Value,
    secrets_set: Vec<String>,
    method: String,
    github_installations: Option<Vec<Installation>>,
    #[serde(skip)]
    webhooks: Option<Webhooks>,
}

#[derive(Clone, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Installation {
    kind: String,
    login: String,
    repository_selection: String,
    suspended: bool,
}

#[derive(Clone, Deserialize)]
struct Webhooks {
    ingress: Vec<Webhook>,
}

#[derive(Clone, Deserialize)]
struct Webhook {
    name: String,
    title: Option<String>,
    url: String,
}

pub(super) struct Accounts {
    spec: Option<Spec>,
    roster: Option<Roster>,
}

fn path(id: &str) -> String {
    format!("/v1/plugins/{}/accounts", segment(id))
}

pub(super) async fn load(client: &Client, server: &Server, spec: Option<Spec>) -> Option<Accounts> {
    let spec = match spec {
        Some(spec) => Some(spec),
        None => {
            let id = server.catalog_id.as_ref()?;
            match client.get::<catalog::Entry>(&catalog::path(id)).await {
                Ok(entry) => Some(entry.accounts?),
                Err(_) => None,
            }
        }
    };
    let path = path(&server.id);
    let mut roster = client.get::<Roster>(&path).await.ok();
    if spec.as_ref().is_some_and(|s| s.guide.is_none())
        && server.capabilities.webhooks()
        && let Some(roster) = &mut roster
    {
        for account in &mut roster.accounts {
            let target = format!("{path}/{}/ingress", segment(&account.id));
            account.webhooks = client.get(&target).await.ok();
        }
    }
    Some(Accounts { spec, roster })
}

impl Accounts {
    pub fn setup(&self, id: &str, allow_browser: bool) -> Option<Action> {
        let spec = self.spec.as_ref()?;
        if !allow_browser && spec.direct_sign_in() {
            return None;
        }
        self.roster
            .as_ref()?
            .accounts
            .is_empty()
            .then(|| spec.edit(path(id), None))
    }

    pub fn section(&self, ui: &Ui, server: &Server) -> Div {
        let (Some(spec), Some(roster)) = (&self.spec, &self.roster) else {
            return ui.section(
                "Accounts",
                vec![ui.line("Couldn’t load accounts", "").child(ui.button(
                    "retry-accounts",
                    "Retry",
                    Action::new(SettingsPane::refresh),
                ))],
            );
        };
        let path = path(&server.id);
        let mut rows = vec![];
        for account in &roster.accounts {
            rows.extend(account.rows(ui, &path, spec));
        }
        let add = if roster.accounts.is_empty() {
            let message = spec.guide.as_ref().map_or("Not signed in", |g| &g.summary);
            rows.push(ui.line(message.to_owned(), ""));
            spec.add_title()
        } else {
            format!("Add {}…", spec.noun())
        };
        rows.push(
            ui.actions()
                .child(ui.button("add-account", add, spec.edit(path, None))),
        );
        ui.section(format!("{}s", spec.noun()), rows)
    }
}

impl Account {
    fn is_oauth(&self) -> bool {
        self.method == "oauth2"
    }

    fn rows(&self, ui: &Ui, path: &str, spec: &Spec) -> Vec<Div> {
        let name = self
            .label
            .as_ref()
            .or(self.identity.as_ref())
            .unwrap_or(&spec.label);
        let expired = self.status == "reauthorize";
        let status = if expired {
            "Sign in again"
        } else {
            "Connected"
        };
        let detail = match &self.identity {
            Some(identity) if identity != name => format!("{identity} · {status}"),
            _ => status.to_owned(),
        };
        let mut row = ui.line(name.clone(), detail);
        let edit = if self.is_oauth() {
            "Sign In Again…"
        } else {
            "Edit…"
        };
        let revisit = spec.edit(path.into(), Some(self.clone()));
        if self.method == "fields" || (self.is_oauth() && expired) {
            row = row.child(
                ui.button(format!("edit-{}", self.id), edit, revisit.clone())
                    .accessibility_label(format!("{edit} {name}")),
            );
        }
        let remove = if self.is_oauth() {
            "Sign Out…"
        } else {
            "Remove…"
        };
        let removal = self.remove(path, name);
        let revisit_item = ui.context_item(edit, revisit);
        let remove_item = ui.context_item(remove, removal.clone());
        let row = row
            .id(format!("plugin-account-{}", self.id))
            .child(
                ui.button(format!("remove-{}", self.id), remove, removal)
                    .accessibility_label(format!("{remove} {name}")),
            )
            .context_menu(move |menu, _, _| menu.item(revisit_item()).item(remove_item().danger()));
        let mut rows = vec![div().child(row)];
        if self.plugin == "dev.codevisor/github" && !expired {
            rows.extend(self.installations(ui));
        }
        if let Some(webhooks) = &self.webhooks {
            for (i, webhook) in webhooks.ingress.iter().enumerate() {
                let title = webhook.title.as_ref().unwrap_or(&webhook.name);
                rows.push(
                    ui.line(title.clone(), "Webhook URL").child(
                        ui.button(
                            format!("copy-{}-{i}", self.id),
                            "Copy URL",
                            Action::copy(webhook.url.clone(), "Webhook URL copied."),
                        )
                        .accessibility_label(format!("Copy {title} webhook URL for {name}")),
                    ),
                );
            }
        }
        rows
    }

    fn installations(&self, ui: &Ui) -> Vec<Div> {
        let Some(installations) = &self.github_installations else {
            return vec![ui.empty("Repository access unavailable")];
        };
        if installations.is_empty() {
            return vec![ui.empty("No GitHub installations")];
        }
        installations
            .iter()
            .map(|install| {
                let detail = if install.suspended {
                    "Suspended"
                } else if install.repository_selection == "all" {
                    "All repositories"
                } else {
                    "Selected repositories"
                };
                ui.line(install.login.clone(), detail)
            })
            .collect()
    }
}

fn capitalized(text: &str) -> String {
    let mut chars = text.chars();
    let Some(first) = chars.next() else {
        return String::new();
    };
    format!("{}{}", first.to_uppercase(), chars.as_str())
}

#[cfg(test)]
mod tests;

impl Spec {
    fn direct_sign_in(&self) -> bool {
        self.oauth.is_some() && self.guide.is_none() && self.fields.is_empty()
    }

    fn noun(&self) -> String {
        capitalized(self.noun.as_deref().unwrap_or("account"))
    }

    fn provider(&self) -> Option<String> {
        match self.oauth.as_ref()?.provider.as_str() {
            "github-plugin" => Some("GitHub".into()),
            "" => None,
            name => Some(capitalized(name)),
        }
    }

    pub fn add_title(&self) -> String {
        if self
            .oauth
            .as_ref()
            .is_some_and(|o| o.provider == "github-plugin")
        {
            return "Add Account…".into();
        }
        if let Some(guide) = &self.guide {
            return format!("{}…", guide.title);
        }
        self.provider().map_or_else(
            || format!("Add {}", self.noun()),
            |p| format!("Sign in with {p}"),
        )
    }

    fn edit(&self, path: String, account: Option<Account>) -> Action {
        if let (Some(guide), None) = (&self.guide, &account) {
            return guide::start(path, self.fields.clone(), guide.clone());
        }
        let sign_in = self.oauth.is_some() && account.as_ref().is_none_or(Account::is_oauth);
        if sign_in && self.fields.is_empty() {
            let mut body = json!({});
            if let Some(account) = account {
                body["accountId"] = json!(account.id);
            }
            return oauth::account(path, body);
        }
        let spec = self.clone();
        Action::edit(move || spec.form(path.clone(), account.as_ref(), sign_in))
    }

    fn form(&self, path: String, account: Option<&Account>, sign_in: bool) -> Form {
        let config = self.fields.clone();
        let existing = account.map(|a| a.id.clone());
        let title = if existing.is_some() {
            "Edit Account"
        } else {
            "Add Account"
        };
        let label = if sign_in {
            self.provider()
                .map_or_else(|| "Sign In".into(), |p| format!("Sign in with {p}"))
        } else if existing.is_some() {
            "Save".into()
        } else {
            "Add".into()
        };
        let mut form = Form::new(title, label, move |v| {
            let mut body = json!({"values":config::submitted(&config,v)?});
            if sign_in {
                if let Some(id) = &existing {
                    body["accountId"] = json!(id);
                }
                return Ok(oauth::account(path.clone(), body));
            }
            body["label"] = json!(v.text("label"));
            if let Some(id) = &existing {
                return Ok(Call::Put(format!("{path}/{}", segment(id)), body).save());
            }
            Ok(Call::Post(path.clone(), body).save())
        });
        if !sign_in {
            form = form.field(
                Field::new("label", "Name")
                    .initial(account.and_then(|a| a.label.clone()).unwrap_or_default())
                    .hint("Optional"),
            );
        }
        config::fields(
            form,
            &self.fields,
            account.map_or(&Value::Null, |a| &a.values),
            account.map_or(&[], |a| a.secrets_set.as_slice()),
        )
    }
}
