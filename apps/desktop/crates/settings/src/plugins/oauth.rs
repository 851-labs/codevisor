use super::*;
use callback::Callback;
use serde::de::DeserializeOwned;
use url::Url;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Authorization {
    authorization_url: String,
    callback_scheme: Option<String>,
    flow_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Connection {
    id: String,
    auth_type: String,
    connection_state: String,
}

#[derive(Deserialize)]
struct Roster {
    accounts: Vec<Identity>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Identity {
    id: String,
    status: String,
    method: String,
    created_at: String,
    github_installations: Option<Vec<accounts::Installation>>,
    scopes: Option<Vec<String>>,
}

impl Roster {
    fn connected(&self, target: &str) -> bool {
        self.accounts.iter().any(|account| {
            account.id == target && account.method == "oauth2" && account.status == "ok"
        })
    }

    fn signed_in(&self, before: &Self, target: Option<&str>) -> bool {
        self.accounts.iter().any(|account| {
            account.method == "oauth2"
                && account.status == "ok"
                && target.is_none_or(|id| id == account.id)
                && !before.accounts.contains(account)
        })
    }
}

#[derive(Clone)]
enum Target {
    Account { path: String, body: Value },
    Server(String),
}

pub(super) fn server(id: &str) -> Action {
    Target::Server(id.into()).start()
}

pub(super) fn account(path: String, body: Value) -> Action {
    Target::Account { path, body }.start()
}

impl Target {
    fn request(&self, scheme: Option<&str>, remote: bool) -> Call {
        let (mut path, body) = match self {
            Self::Account { path, body } => (format!("{path}/oauth/start"), body.clone()),
            Self::Server(id) => (format!("/v1/mcps/{}/oauth-start", segment(id)), json!({})),
        };
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        if let Some(app) = scheme {
            query.append_pair("app", app);
        }
        if remote {
            query.append_pair("crossDevice", "1");
        }
        let params = query.finish();
        if !params.is_empty() {
            path.push('?');
            path.push_str(&params);
        }
        Call::Post(path, body)
    }

    fn start(self) -> Action {
        Action::with_client(move |pane, client, cx| {
            let scheme = pane
                .plugin_callback_scheme
                .clone()
                .filter(|_| desktop_ui::browser_sign_in::ready(cx));
            let request = self.request(scheme.as_deref(), client.is_remote());
            let target = self.clone();
            pane.run(
                cx,
                async move {
                    let before = match &target {
                        Self::Server(_) => None,
                        Self::Account { path, .. } => Some(client.get::<Roster>(path).await?),
                    };
                    let auth = request.send::<Authorization>(&client).await;
                    Ok((target, before, auth, client))
                },
                move |pane, (target, before, auth, client), cx| {
                    let auth = match auth {
                        Ok(auth) => auth,
                        Err(error) => {
                            pane.error = Some(start_failure(&error, client.is_remote()));
                            return;
                        }
                    };
                    let Some(form) = target.form(&auth, scheme.as_deref(), before, client, cx)
                    else {
                        pane.error =
                            Some("Couldn’t verify the sign-in link. Cancel and try again.".into());
                        return;
                    };
                    let open = Action::link(auth.authorization_url);
                    pane.edit(form.extra("Open in Browser", open.clone()), cx);
                    open.invoke(pane, cx);
                },
            );
        })
    }

    fn form(
        self,
        auth: &Authorization,
        scheme: Option<&str>,
        before: Option<Roster>,
        client: Client,
        cx: &mut Context<SettingsPane>,
    ) -> Option<Form> {
        if !action::safe_link(&auth.authorization_url) {
            return None;
        }
        if let Some(callback) = auth.callback_scheme.as_deref() {
            if !matches!(self, Self::Account { .. }) || callback != scheme? {
                return None;
            }
            let url = Url::parse(&auth.authorization_url).ok()?;
            return Some(Callback::new(&url, callback, auth.flow_id.as_deref()?)?.form());
        }
        Some(match self {
            Self::Account { path, body } => {
                let before = before?;
                let account = body["accountId"].as_str().map(str::to_owned);
                if account.as_deref().is_some_and(|id| before.connected(id)) {
                    return Some(
                        Form::new("Sign In Again", "Done", |_| Ok(Action::new(SettingsPane::saved)))
                            .note("Approve the request in your browser, then choose Done to refresh this account."),
                    );
                }
                waiting(path, client, cx, move |current: &Roster| {
                    current.signed_in(&before, account.as_deref())
                })
            }
            Self::Server(id) => waiting(
                "/v1/mcps".into(),
                client,
                cx,
                move |servers: &Vec<Connection>| {
                    servers.iter().any(|s| {
                        s.id == id && s.auth_type == "oauth" && s.connection_state == "connected"
                    })
                },
            ),
        })
    }
}

fn start_failure(error: &anyhow::Error, remote: bool) -> String {
    if let Some(response) = error.downcast_ref::<desktop_core::ServerError>() {
        if response.status == 409 && remote {
            return "Couldn’t start sign-in remotely. Try signing in on the machine running this plugin.".into();
        }
        if response.status == 400
            && response
                .message
                .starts_with("Start this sign-in from the Codevisor app")
        {
            return "This sign-in needs an app callback. Sign in to Codevisor Cloud on the machine running this plugin and try again.".into();
        }
    }
    action::failure(error, "start sign-in")
}

fn waiting<T: DeserializeOwned + Send + 'static>(
    path: String,
    client: Client,
    cx: &mut Context<SettingsPane>,
    ready: impl Fn(&T) -> bool + 'static,
) -> Form {
    let check = Call::Get(path);
    let ready = std::rc::Rc::new(ready);
    let test = ready.clone();
    let manual = check.clone().then(move |pane, value: T, cx| {
        if test(&value) {
            pane.saved(cx);
        } else {
            pane.message = Some(
                "Waiting for sign-in. Finish in your browser or cancel to return to the plugin."
                    .into(),
            );
        }
    });
    let mut form = Form::new("Sign In", "Check Sign-In", move |_| Ok(manual.clone()))
        .note("Complete authorization in your browser. Codevisor will check for the connection automatically.");
    form.poll = Some(check.watch(
        client,
        cx,
        move |value| ready(value),
        |pane, _, cx| pane.saved(cx),
    ));
    form
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_and_remote_starts_send_the_right_callback_and_request_body() {
        let target = Target::Server("test".into());
        let Call::Post(path, body) = target.request(None, false) else {
            panic!()
        };
        assert_eq!(path, "/v1/mcps/test/oauth-start");
        assert_eq!(body, json!({}));
        let Call::Post(path, _) = target.request(None, true) else {
            panic!()
        };
        assert_eq!(path, "/v1/mcps/test/oauth-start?crossDevice=1");
        let draft = json!({"accountId":"test","values":{"key":"abc"}});
        let target = Target::Account {
            path: "/v1/plugins/id/accounts".into(),
            body: draft.clone(),
        };
        let Call::Post(path, body) = target.request(Some("codevisor-dev"), true) else {
            panic!()
        };
        assert_eq!(
            path,
            "/v1/plugins/id/accounts/oauth/start?app=codevisor-dev&crossDevice=1"
        );
        assert_eq!(body, draft);
    }

    #[test]
    fn reauthorization_waits_for_a_change_to_the_requested_oauth_account() {
        let roster = |id: &str, method: &str, status: &str| {
            serde_json::from_value::<Roster>(json!({
                "accounts":[{"id":id,"method":method,"status":status,"createdAt":"fixture"}]
            }))
            .unwrap()
        };
        let before = roster("a", "oauth2", "reauthorize");
        let after = roster("a", "oauth2", "ok");
        assert!(!before.connected("a"));
        assert!(after.connected("a"));
        assert!(!after.connected("b"));
        assert!(!roster("a", "fields", "ok").connected("a"));
        assert!(after.signed_in(&before, Some("a")));
        assert!(!after.signed_in(&before, Some("b")));
        assert!(!after.signed_in(&after, None));
        assert!(roster("b", "oauth2", "ok").signed_in(&before, None));
        assert!(!roster("a", "fields", "ok").signed_in(&before, None));
        assert!(!roster("b", "oauth2", "reauthorize").signed_in(&before, None));
    }

    #[test]
    fn remote_sign_in_failure_suggests_the_connected_machine_without_echoing_details() {
        let error = desktop_core::ServerError {
            status: reqwest::StatusCode::CONFLICT,
            message: "private server details".into(),
        }
        .into();
        assert!(start_failure(&error, true).contains("machine running this plugin"));
        assert!(!start_failure(&error, true).contains("private"));
        assert!(!start_failure(&error, false).contains("remotely"));
    }

    #[test]
    fn approving_a_new_installation_on_the_same_github_account_finishes_sign_in() {
        let roster = |installations: Value| {
            serde_json::from_value::<Roster>(json!({
                "accounts":[{"id":"same","method":"oauth2","status":"ok","createdAt":"fixture",
                    "githubInstallations": installations}]
            }))
            .unwrap()
        };
        let before = roster(json!([]));
        let after = roster(json!([{
            "kind":"organization","login":"example","repositorySelection":"selected","suspended":false
        }]));
        assert!(after.signed_in(&before, None));
        assert!(!after.signed_in(&after, None));
        assert!(!after.signed_in(&before, Some("other")));
    }
}
