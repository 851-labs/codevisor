use super::*;
use desktop_callbacks::{PluginResponse, plugin_response, plugin_return_state, valid_scheme};
use url::Url;

#[derive(Clone)]
pub(super) struct Callback {
    scheme: String,
    state: String,
}

enum Return {
    Authorized(Call),
    Denied(Call),
}

impl SettingsPane {
    pub fn set_plugin_callback_scheme(&mut self, scheme: &str) -> bool {
        if !valid_scheme(scheme) {
            return false;
        }
        self.plugin_callback_scheme = Some(scheme.into());
        true
    }

    pub fn handle_plugin_callback(&mut self, url: &str, cx: &mut Context<Self>) -> bool {
        if self.machine.is_none() || self.saving || self.confirmation.is_some() {
            return false;
        }
        let Some(action) = self
            .form
            .as_ref()
            .and_then(|form| form.on_url.as_ref()?(url))
        else {
            return false;
        };
        action.invoke(self, cx);
        true
    }
}

impl Callback {
    pub fn new(start: &Url, scheme: &str, flow: &str) -> Option<Self> {
        if !action::safe_link(start.as_str()) || start.fragment().is_some() {
            return None;
        }
        let mut states = start.query_pairs().filter(|(key, _)| key == "state");
        let (_, state) = states.next()?;
        if states.next().is_some() {
            return None;
        }

        let origin = start.origin().ascii_serialization();
        let state = plugin_return_state(&state, scheme, flow, &origin)?;
        Some(Self {
            scheme: scheme.into(),
            state: state.into(),
        })
    }

    fn complete(&self, raw: &str) -> Option<Return> {
        Some(match plugin_response(raw, &self.scheme, &self.state)? {
            PluginResponse::Authorized(code) => Return::Authorized(self.post("code", &code)?),
            PluginResponse::Denied => Return::Denied(self.post("error", "access_denied")?),
        })
    }

    fn post(&self, key: &str, value: &str) -> Option<Call> {
        let callback = Url::parse_with_params(
            &format!("{}://plugin-oauth", self.scheme),
            [("state", self.state.as_str()), (key, value)],
        )
        .ok()?;
        Some(Call::Post(
            "/v1/plugins/oauth/complete".into(),
            json!({"callbackUrl": callback.as_str()}),
        ))
    }

    fn action(&self, raw: &str) -> Option<Action> {
        Some(match self.complete(raw)? {
            Return::Denied(cancel) => Action::with_client(move |pane, client, cx| {
                let cancel = cancel.clone();
                pane.run(
                    cx,
                    async move {
                        let _ = cancel.send::<Value>(&client).await;
                        Ok(())
                    },
                    |pane, (), cx| {
                        pane.dismiss(cx);
                        pane.reload(cx);
                        pane.message = Some("Sign-in was canceled. You can start again.".into());
                    },
                );
            }),
            Return::Authorized(call) => call.then(|pane, response: Completion, cx| {
                if response.completed {
                    pane.saved(cx);
                } else {
                    pane.error = Some("Sign-in didn’t complete. Start again.".into());
                }
            }),
        })
    }

    pub fn form(self) -> Form {
        let manual = self.clone();
        let mut form = Form::new("Complete Sign-In", "Complete Sign-In", move |v| {
            manual.action(v.raw("url")).ok_or_else(|| anyhow::anyhow!("Use the callback URL from this sign-in attempt."))
        })
        .primary(|v| v.optional("url").map(|_| "Complete Sign-In".into()))
        .note("Approve the request in your browser. If Codevisor doesn’t open automatically, paste the callback URL here.")
        .field(Field::new("url", "Callback URL").secret().required());
        form.on_url = Some(Box::new(move |url| self.action(url)));
        form
    }
}

#[derive(Deserialize)]
struct Completion {
    completed: bool,
}

#[cfg(test)]
mod tests;
