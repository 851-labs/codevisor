use super::*;

#[derive(Clone)]
pub(super) struct Login {
    host: Host,
    shared: Option<Shared>,
    backend: Backend,
    provider: Selection,
    pub name: String,
    flow_id: Option<String>,
    opened: Option<String>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Flow {
    id: String,
    provider_id: String,
    account_id: Option<String>,
    state: String,
    prompt: Option<Prompt>,
    event: Option<Event>,
    authorization: Option<Authorization>,
    harness_name: Option<String>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Event {
    message: Option<String>,
    url: Option<String>,
    verification_url: Option<String>,
    user_code: Option<String>,
}

#[derive(Deserialize, PartialEq)]
struct Authorization {
    url: String,
    instructions: String,
}

impl Login {
    pub fn new(host: &Host, catalog: &Catalog, provider: &Provider) -> Self {
        Self {
            host: host.clone(),
            shared: catalog.shared.clone(),
            backend: catalog.backend.clone(),
            name: provider.name.clone(),
            provider: provider.into(),
            flow_id: None,
            opened: None,
        }
    }

    pub fn shared(&self) -> bool {
        self.shared.is_some()
    }

    pub fn impact(&self) -> String {
        if self.shared() {
            format!(
                "This affects machines using the shared sign-in managed through {}.",
                self.host.name
            )
        } else {
            format!(
                "This affects {} and may also affect other machines using a shared sign-in.",
                self.host.name
            )
        }
    }

    pub fn destination(&self) -> String {
        if self.shared() {
            format!(
                "This sign-in is shared through {} with machines that sync these credentials.",
                self.host.name
            )
        } else {
            format!("Sign in on {}.", self.host.name)
        }
    }

    pub fn save_key(&self, value: &str, metadata: Option<Value>) -> Result<Action> {
        let shared = self.shared.as_ref().context("Choose a shared provider")?;
        let key = shared::Key {
            value: value.into(),
            metadata,
        };
        Ok(shared.edit(&self.host, self.provider.clone(), Some(key)))
    }

    pub fn remove(&self) -> Action {
        if let Some(shared) = &self.shared {
            return shared.edit(&self.host, self.provider.clone(), None);
        }
        self.host.save(Call::Delete(self.provider_path()))
    }

    fn provider_path(&self) -> String {
        format!(
            "{}/{}",
            self.backend.providers(),
            segment(&self.provider.id)
        )
    }

    pub fn begin(&self, body: Value) -> Action {
        if let Some(shared) = &self.shared {
            return match shared.login(&self.provider.id, body) {
                Ok(call) => self.request(call),
                Err(_) => Action::new(|pane, _| {
                    pane.error = Some("Choose a supported sign-in method.".into())
                }),
            };
        }
        self.request(Call::Post(format!("{}/login", self.provider_path()), body))
    }

    fn request(&self, call: Call) -> Action {
        let login = self.clone();
        self.host.then(call, move |pane, flow: Flow, cx| {
            login.clone().present(flow, pane, cx)
        })
    }

    fn present(mut self, flow: Flow, pane: &mut SettingsPane, cx: &mut Context<SettingsPane>) {
        if !self.host.connected() {
            return;
        }
        if !flow.matches(&self.backend, &self.provider.id, self.flow_id.as_deref()) {
            pane.error = Some(
                "The sign-in response didn’t match this provider. Cancel and try again.".into(),
            );
            return;
        }
        match flow.state.as_str() {
            "complete" => return pane.saved(cx),
            "waiting" | "running" => (),
            _ => {
                if self.flow_id.is_some() {
                    pane.form = None;
                    pane.focus_pending = true;
                    pane.scroll = gpui::ScrollHandle::new();
                }
                pane.error =
                    Some("Couldn’t sign in. Start again or choose a different method.".into());
                return;
            }
        }
        self.flow_id = Some(flow.id.clone());
        let path = format!("{}/auth-flows/{}", self.backend.root(), segment(&flow.id));
        let mut open = None;
        if let Some(url) = flow.url()
            && self.opened.as_deref() != Some(url)
        {
            self.opened = Some(url.into());
            open = Some(Action::link(url.to_owned()));
        }
        let mut form = self.form(&flow, &path).cancel({
            let path = path.clone();
            let host = self.host.clone();
            async move {
                host.send::<Value>(Call::Delete(path)).await?;
                Ok(())
            }
        });
        if !(flow.harness_name.is_some() && flow.state == "waiting") {
            form.poll = Some(self.host.clone().watch(
                Call::Get(path),
                cx,
                move |next: &Flow| next != &flow,
                move |pane, next, cx| self.present(next, pane, cx),
            ));
        }
        pane.edit(form, cx);
        if let Some(open) = open {
            open.invoke(pane, cx);
        }
    }

    fn form(&self, flow: &Flow, path: &str) -> Form {
        let title = format!(
            "Sign in to {}",
            flow.harness_name.as_ref().unwrap_or(&self.name)
        );
        let login = self.clone();
        let mut form = match flow.field(&self.backend) {
            Some(field) => {
                let answer = format!("{path}/answer");
                Form::new(title, "Continue", move |values| {
                    let body = login.backend.answer(values.text("answer"));
                    Ok(login.request(Call::Post(answer.clone(), body)))
                })
                .field(field)
                .require_complete()
            }
            None => {
                let status = Call::Get(path.into());
                Form::new(title, "Check Sign-In", move |_| {
                    Ok(login.request(status.clone()))
                })
            }
        }
        .note(format!("{} {}", self.destination(), flow.instructions()));
        if let Some(code) = flow.event.as_ref().and_then(|e| e.user_code.as_ref()) {
            form = form
                .field(Field::new("device", "Verification code").info(code.clone()))
                .extra("Copy Code", Action::copy(code.clone(), "Code copied."));
        }
        if let Some(url) = flow.url() {
            form = form.extra("Open Sign-In Page", Action::link(url.to_owned()));
        }
        form
    }
}

impl Backend {
    fn answer(&self, value: &str) -> Value {
        match self {
            Self::Pi => json!({"value":value}),
            Self::OpenCode(_) => json!({"code":value}),
        }
    }
}

impl Flow {
    fn matches(&self, backend: &Backend, provider: &str, flow: Option<&str>) -> bool {
        let profile = match backend {
            Backend::Pi => None,
            Backend::OpenCode(id) => Some(id),
        };
        self.provider_id == provider
            && valid_id(&self.id)
            && flow.is_none_or(|id| id == self.id)
            && self.account_id.as_ref() == profile
    }

    fn field(&self, backend: &Backend) -> Option<Field> {
        if self.state != "waiting" {
            return None;
        }
        match backend {
            Backend::Pi => self.prompt.as_ref().map(|prompt| {
                if prompt.kind == "select" {
                    prompt.field("answer")
                } else {
                    Field::new("answer", prompt.message.clone())
                        .secret()
                        .required()
                }
            }),
            Backend::OpenCode(_) => Some(
                Field::new("answer", "Authorization Code")
                    .hint("Paste code")
                    .secret()
                    .required(),
            ),
        }
    }

    fn instructions(&self) -> &str {
        self.authorization
            .as_ref()
            .map(|a| a.instructions.as_str())
            .or_else(|| self.event.as_ref()?.message.as_deref())
            .filter(|s| !s.is_empty())
            .unwrap_or(if self.state == "waiting" {
                ""
            } else {
                "Waiting for sign-in…"
            })
    }

    fn url(&self) -> Option<&str> {
        self.authorization
            .as_ref()
            .map(|a| a.url.as_str())
            .or_else(|| {
                let event = self.event.as_ref()?;
                event.url.as_deref().or(event.verification_url.as_deref())
            })
            .filter(|url| !url.is_empty())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(profile: &str) -> Flow {
        serde_json::from_value(json!({
            "id":"fixture","providerId":"example","accountId":profile,
            "state":"waiting","harnessName":"Example"
        }))
        .unwrap()
    }

    #[test]
    fn waiting_opencode_flows_accept_codes_even_without_a_browser_url() {
        let backend = Backend::OpenCode("profile".into());
        let flow = fixture("profile");
        assert!(flow.url().is_none());
        assert!(flow.field(&backend).is_some());
        assert_eq!(backend.answer("abc"), json!({"code":"abc"}));
        assert_eq!(Backend::Pi.answer("value"), json!({"value":"value"}));
    }

    #[test]
    fn ignores_responses_for_other_profiles_providers_and_flows() {
        let backend = Backend::OpenCode("profile".into());
        let accepts = |flow: &Flow| flow.matches(&backend, "example", Some("fixture"));
        assert!(accepts(&fixture("profile")));
        assert!(!accepts(&fixture("other")));
        let mut flow = fixture("profile");
        flow.provider_id = "unexpected".into();
        assert!(!accepts(&flow));
        let mut flow = fixture("profile");
        flow.id = "stale".into();
        assert!(!accepts(&flow));
    }

    #[test]
    fn pi_progress_can_change_to_a_device_prompt_on_the_same_page() {
        let flow = |event: Value| {
            serde_json::from_value::<Flow>(json!({
                "id":"fixture","providerId":"example","state":"running","event":event
            }))
            .unwrap()
        };
        let first = flow(json!({"type":"auth_url","url":"https://example.test/authorize"}));
        let second = flow(
            json!({"type":"device_code","verificationUrl":"https://example.test/authorize","userCode":"device"}),
        );
        assert_eq!(first.url(), second.url());
        assert!(first != second);
    }
}
