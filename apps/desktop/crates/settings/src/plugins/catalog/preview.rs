use super::*;
use std::sync::Arc;

#[derive(Clone)]
pub(in crate::plugins) struct Preview {
    pub(super) entry: Arc<Entry>,
    age_rating: Option<u8>,
}

#[derive(Deserialize)]
struct SignIn {
    oauth: OAuth,
}

enum SignInCheck {
    Changed,
    Ready(Option<SignIn>),
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(super) enum OAuth {
    None,
    Optional,
    Required,
}

impl Preview {
    pub(super) fn new(entry: Entry, policy: &Policy) -> Self {
        Self {
            age_rating: policy.rating(&entry),
            entry: Arc::new(entry),
        }
    }

    pub(in crate::plugins) async fn current(&self, client: &Client) -> Result<bool> {
        let current = client.get::<Entry>(&path(&self.entry.id)).await?;
        Ok(current == *self.entry)
    }

    pub(in crate::plugins) fn receipt(&self) -> consent::Receipt {
        let entry = &self.entry;
        let metadata = consent::Metadata {
            name: entry.name.clone(),
            publisher: entry.publisher_id().to_ascii_lowercase(),
            version: entry.version.clone(),
            description: Some(entry.description.clone()),
            age_rating: self.age_rating,
            capabilities: Some(entry.capabilities.totals()),
        };
        consent::Receipt::new(&entry.id, &entry.version, metadata)
    }

    pub(super) fn setup(&self, block: Option<Action>) -> Action {
        let preview = self.clone();
        Action::edit(move || {
            if preview.entry.install.kind != "remote" || preview.entry.accounts.is_some() {
                return preview.form(OAuth::None, block.clone());
            }
            let check = preview.check_sign_in(block.clone());
            let form = Form::new(
                format!("Add {}", preview.entry.name),
                "Check Sign-In",
                move |_| Ok(check.clone()),
            );
            preview.entry.details(form.note(format!(
                "{}\n\nCheck Sign-In contacts the plugin’s server to see which sign-in options it supports.",
                preview.summary()
            )), block.clone())
        })
    }

    fn check_sign_in(&self, block: Option<Action>) -> Action {
        let preview = self.clone();
        Action::with_client(move |pane, client, cx| {
            let preview = preview.clone();
            let block = block.clone();
            pane.run(
                cx,
                async move {
                    let check = preview.sign_in_requirements(&client).await?;
                    Ok((preview, check))
                },
                move |pane, (preview, check), cx| {
                    let SignInCheck::Ready(result) = check else {
                        return changed(pane, cx);
                    };
                    let mode = result.as_ref().map_or(OAuth::None, |s| s.oauth);
                    pane.edit(preview.form(mode, block), cx);
                    if result.is_none() {
                        pane.message = Some("Couldn’t check sign-in requirements. You may need to authorize this plugin after installation.".into());
                    }
                },
            );
        })
    }

    async fn sign_in_requirements(&self, client: &Client) -> Result<SignInCheck> {
        if !self.current(client).await? {
            return Ok(SignInCheck::Changed);
        }
        let target = format!("{}/sign-in", path(&self.entry.id));
        Ok(SignInCheck::Ready(client.get(&target).await.ok()))
    }

    pub(super) fn summary(&self) -> String {
        let rating = self
            .age_rating
            .map(|r| format!(" · {r}+"))
            .unwrap_or_default();
        let entry = &self.entry;
        let source = if entry.publisher.eq_ignore_ascii_case(entry.publisher_id()) {
            entry.id.clone()
        } else {
            format!("{} ({})", entry.publisher, entry.id)
        };
        let mut lines = vec![format!(
            "{source} · {}{rating}\n{}",
            entry.version, entry.description
        )];
        if entry.capabilities.is_empty() {
            lines.push(
                "This plugin hasn’t listed its capabilities. Check its tools after connecting."
                    .into(),
            );
        }
        if entry.install.kind == "bundled" {
            lines.push("Runs on the connected machine using the bundled plugin.".into());
        } else if let Some(command) = &entry.install.command {
            lines.push(mcp::command_summary(
                mcp::program(command),
                entry.install.args.len(),
            ));
        }
        if let Some(origin) = entry.install.url.as_deref().and_then(mcp::origin) {
            lines.push(format!("Connects to {origin}"));
        }
        lines.push(format!(
            "{CONSENT} By installing, you agree to the Plugin Terms."
        ));
        lines.join("\n\n")
    }

    fn form(&self, mode: OAuth, block: Option<Action>) -> Form {
        let preview = self.clone();
        let sign_in = format!("Sign in with {}", self.entry.name);
        let label = match &self.entry.accounts {
            Some(spec) => spec.add_title(),
            None if mode != OAuth::None => sign_in.clone(),
            None => "Install".into(),
        };
        let form = Form::new(format!("Add {}", self.entry.name), label, move |values| {
            preview.review(mode, values)
        });
        let mut form = self.entry.details(form.note(self.summary()), block);
        if mode == OAuth::Optional {
            form = form
                .field(Field::new("oauth", "Sign in during setup").toggle(true))
                .primary(move |v| {
                    Some(if v.checked("oauth") {
                        sign_in.clone()
                    } else {
                        "Use Without Signing In".into()
                    })
                });
        }
        config::fields(form, &self.entry.install.fields, &Value::Null, &[])
    }

    fn review(&self, mode: OAuth, values: &Values) -> Result<Action> {
        let (call, setup) = self.entry.install_request(mode, values)?;
        let submit = match &setup {
            Setup::Account(_) => "Install and Continue",
            Setup::SkipSignIn => "Install Without Signing In",
            Setup::Automatic if mode != OAuth::None => "Install and Sign In",
            Setup::Automatic => "Install",
        };
        let mut detail = self.summary();
        if !self.entry.capabilities.is_empty() {
            detail.push_str("\n\n");
            detail.push_str(&self.entry.capabilities.preview());
        }
        let install = installed(call, setup);
        let title = format!("Install “{}”?", self.entry.name);
        Ok(
            consent::Grant::Catalog(self.clone()).review(title, detail, submit, move |approval| {
                approval.before(install.clone())
            }),
        )
    }
}
