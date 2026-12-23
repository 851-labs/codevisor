use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Provider {
    id: String,
    name: String,
    methods: Vec<Method>,
    credential_type: Option<String>,
    account_label: Option<String>,
}

#[derive(Clone, Deserialize)]
#[serde(untagged)]
enum Method {
    Pi(String),
    OpenCode {
        id: String,
        label: String,
        #[serde(rename = "type")]
        kind: String,
        prompts: Vec<Prompt>,
    },
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Prompt {
    #[serde(default)]
    key: String,
    #[serde(rename = "type")]
    kind: String,
    message: String,
    placeholder: Option<String>,
    options: Vec<Choice>,
    required: Option<bool>,
    default_value: Option<String>,
    when: Option<Condition>,
}
#[derive(Clone, Deserialize)]
struct Choice {
    label: String,
    #[serde(alias = "id")]
    value: String,
}
#[derive(Clone, Deserialize)]
struct Condition {
    key: String,
    op: String,
    value: String,
}

struct Providers {
    base: String,
    root: String,
    providers: Vec<Provider>,
}

pub(crate) async fn providers(client: &Client, id: &str, account: &str) -> Result<Box<dyn Screen>> {
    let root = format!("/v1/harnesses/{}", segment(id));
    let base = match id {
        "pi" => format!("{root}/providers"),
        "opencode" => format!("{root}/accounts/{}/providers", segment(account)),
        _ => anyhow::bail!("Unsupported provider"),
    };
    let mut providers: Vec<Provider> = client.get(&base).await?;
    providers.sort_by_cached_key(|p| (p.credential_type.is_none(), p.name.to_lowercase()));
    Ok(Box::new(Providers {
        base,
        root,
        providers,
    }))
}

impl Screen for Providers {
    fn body(&self, ui: &Ui) -> Div {
        let mut rows: Vec<_> = self
            .providers
            .iter()
            .filter(|p| ui.matches(&p.name))
            .map(|p| {
                let path = format!("{}/{}", self.base, segment(&p.id));
                let mut row = ui.line(
                    p.name.clone(),
                    p.account_label
                        .as_ref()
                        .or(p.credential_type.as_ref())
                        .cloned()
                        .unwrap_or_default(),
                );
                let items: Vec<_> = p
                    .methods
                    .iter()
                    .map(|m| (m.label(), false, m.start(&path, &self.root)))
                    .collect();
                if !items.is_empty() {
                    row = row.child(ui.menu(format!("login-{}", p.id), "Sign In", items));
                }
                if p.credential_type.is_some() {
                    let logout = Call::Delete(path).save().confirm(
                        format!("Sign out of {}?", p.name),
                        "The saved provider credentials will be removed.",
                        "Sign Out",
                    );
                    row = row.child(ui.button(p.id.clone(), "Sign Out…", logout));
                }
                row
            })
            .collect();
        if rows.is_empty() {
            rows.push(ui.empty("No matching providers"));
        }
        ui.stack()
            .child(ui.search())
            .child(ui.section("Providers", rows))
    }
}

impl Method {
    fn label(&self) -> String {
        match self {
            Self::Pi(method) => {
                if method == "api_key" {
                    "API key".into()
                } else {
                    "OAuth".into()
                }
            }
            Self::OpenCode { label, .. } => label.clone(),
        }
    }
    fn start(&self, path: &str, root: &str) -> Action {
        let target = format!("{path}/login");
        let root = root.to_owned();
        match self {
            Self::Pi(method) => request(Call::Post(target, json!({"method":method})), root),
            Self::OpenCode {
                id,
                kind,
                prompts,
                label,
            } => {
                let api = kind == "api";
                let id = id.clone();
                if !api && prompts.is_empty() {
                    return request(Call::Post(target, json!({"methodId":id})), root);
                }
                let fields = prompts.clone();
                let label = label.clone();
                Action::edit(move || {
                    let target = target.clone();
                    let root = root.clone();
                    let id = id.clone();
                    let mut form = Form::new(label.clone(), "Continue", move |values| {
                        let mut inputs = values.0.clone();
                        let key = inputs.remove("!apiKey");
                        inputs.retain(|_, value| !value.trim().is_empty());
                        let mut body = json!({"methodId":id,"inputs":inputs});
                        if let Some(key) = key {
                            body["apiKey"] = json!(key.trim());
                        }
                        Ok(request(Call::Post(target.clone(), body), root.clone()))
                    });
                    for prompt in &fields {
                        form = form.field(prompt.field(&prompt.key));
                    }
                    if api {
                        form = form.field(Field::new("!apiKey", "API key").required().secret());
                    }
                    form
                })
            }
        }
    }
}

impl Prompt {
    fn field(&self, key: &str) -> Field {
        let mut field = Field::new(key, self.message.clone())
            .hint(self.placeholder.clone().unwrap_or_default());
        if self.required.unwrap_or(true) {
            field = field.required();
        }
        if self.kind == "select" {
            field = field.choice(
                self.options
                    .iter()
                    .map(|o| (o.value.clone(), o.label.clone()))
                    .collect(),
            );
        } else if matches!(self.kind.as_str(), "secret" | "manual_code")
            || self.key.to_lowercase().contains("token")
        {
            field = field.secret();
        }
        if let Some(value) = &self.default_value {
            field = field.initial(value.clone());
        }
        if let Some(when) = &self.when {
            field = field.when(when.key.clone(), when.value.clone(), when.op == "eq");
        }
        field
    }
}

#[derive(Deserialize)]
struct Flow {
    id: String,
    state: String,
    prompt: Option<Prompt>,
    event: Option<Event>,
    authorization: Option<Authorization>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    message: Option<String>,
    url: Option<String>,
    verification_url: Option<String>,
    user_code: Option<String>,
}
#[derive(Deserialize)]
struct Authorization {
    url: String,
    method: String,
    instructions: String,
}

fn request(call: Call, root: String) -> Action {
    call.then(move |pane, flow: Flow, cx| flow.present(root.clone(), pane, cx))
}

impl Flow {
    fn present(self, root: String, pane: &mut SettingsPane, cx: &mut Context<SettingsPane>) {
        match self.state.as_str() {
            "complete" => {
                pane.saved(cx);
                return;
            }
            "error" => {
                pane.form = None;
                pane.error =
                    Some("Couldn’t sign in. Start again or choose a different method.".into());
                return;
            }
            _ => (),
        }
        let path = format!("{root}/auth-flows/{}", segment(&self.id));
        let field = if let Some(prompt) = &self.prompt {
            Some(prompt.field("value"))
        } else if self
            .authorization
            .as_ref()
            .is_some_and(|a| a.method == "code")
        {
            Some(Field::new("code", "Authorization code").secret().required())
        } else {
            None
        };
        let mut form = if let Some(field) = field {
            let answer = format!("{path}/answer");
            let root = root.clone();
            Form::new("Sign In", "Continue", move |v| {
                Ok(request(
                    Call::Post(answer.clone(), json!(v.0)),
                    root.clone(),
                ))
            })
            .field(field)
        } else {
            let status = path.clone();
            let base = root.clone();
            let mut form = Form::new("Sign In", "Check Sign-In", move |_| {
                Ok(request(Call::Get(status.clone()), base.clone()))
            });
            let client = pane.client.clone();
            let target = path.clone();
            let previous = self.link();
            form.poll = Some(desktop_ui::run(
                cx,
                async move {
                    for _ in 0..300 {
                        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
                        let next: Flow = client.get(&target).await?;
                        if next.prompt.is_some()
                            || matches!(next.state.as_str(), "complete" | "error")
                            || next.link() != previous
                        {
                            return Ok(next);
                        }
                    }
                    anyhow::bail!("Sign-in expired")
                },
                move |pane, result, cx| {
                    if pane.saving {
                        return;
                    }
                    match result {
                        Ok(next) => next.present(root, pane, cx),
                        Err(_) => {
                            pane.error = Some(
                                "Couldn’t verify sign-in. Check again or cancel and retry.".into(),
                            )
                        }
                    }
                },
            ));
            form
        };
        let mut note = self
            .authorization
            .as_ref()
            .map(|a| a.instructions.clone())
            .or_else(|| self.event.as_ref()?.message.clone())
            .unwrap_or_default();
        if let Some(code) = self.event.as_ref().and_then(|e| e.user_code.as_deref()) {
            note.push_str(&format!("\nVerification code: {code}"));
        }
        if let Some(url) = self.link() {
            form = form.extra("Open in Browser", Action::link(url));
        }
        pane.edit(form.note(note).cancel(Call::Delete(path)), cx);
    }

    fn link(&self) -> Option<String> {
        self.authorization
            .as_ref()
            .map(|a| a.url.clone())
            .or_else(|| {
                let event = self.event.as_ref()?;
                event.verification_url.clone().or_else(|| event.url.clone())
            })
    }
}
