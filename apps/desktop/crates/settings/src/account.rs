use super::*;
use anyhow::ensure;
use reqwest::{
    Method,
    header::{AUTHORIZATION, HeaderValue},
};
use serde::de::DeserializeOwned;
use url::Url;

#[derive(Clone)]
pub struct CloudSession {
    origin: String,
    authorization: HeaderValue,
    http: reqwest::Client,
}

impl CloudSession {
    pub fn new(origin: &str, token: &str) -> Result<Self> {
        ensure!(action::safe_link(origin), "Use a secure Cloud origin.");
        let url = Url::parse(origin)?;
        ensure!(
            url.path() == "/" && url.query().is_none() && url.fragment().is_none(),
            "Enter only the Cloud origin."
        );
        ensure!(!token.trim().is_empty(), "A signed-in session is required.");
        let mut authorization = HeaderValue::from_str(&format!("Bearer {}", token.trim()))?;
        authorization.set_sensitive(true);
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(25))
            .build()?;
        Ok(Self {
            origin: url.origin().ascii_serialization(),
            authorization,
            http,
        })
    }

    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        self.http
            .request(method, format!("{}/api/{path}", self.origin))
            .header(AUTHORIZATION, self.authorization.clone())
    }

    pub(super) fn runner_update_request(
        &self,
        sandbox: &str,
        apply: bool,
    ) -> Result<reqwest::RequestBuilder> {
        ensure!(
            !matches!(sandbox, "" | "." | "..")
                && sandbox
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')),
            "Invalid sandbox identifier."
        );
        let suffix = if apply { "/apply" } else { "" };
        Ok(self.request(
            Method::POST,
            &format!("sandboxes/{}/update{suffix}", segment(sandbox)),
        ))
    }

    pub(super) fn plugin_consent_request(&self) -> reqwest::RequestBuilder {
        self.request(Method::POST, "plugins/consent")
    }

    pub(super) fn plugin_policy_request(&self) -> reqwest::RequestBuilder {
        self.http.get(format!("{}/plugins/policy", self.origin))
    }

    async fn send(&self, method: Method, path: &str) -> Result<reqwest::Response> {
        let response = self.request(method, path).send().await?;
        desktop_core::checked(response).await
    }

    pub(super) async fn get<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        Ok(self.send(Method::GET, path).await?.json().await?)
    }
}

impl SettingsPane {
    pub fn set_cloud_session(&mut self, session: Option<CloudSession>, cx: &mut Context<Self>) {
        let changed = match (&self.cloud, &session) {
            (Some(old), Some(new)) => {
                old.origin != new.origin || old.authorization != new.authorization
            }
            (None, None) => false,
            _ => true,
        };
        self.cloud = session;
        if changed {
            self.set_update_cloud(self.cloud.clone(), cx);
        }
        if self.machine.is_none() {
            cx.notify();
            return;
        }
        if self.history.current == Page::Tab(SettingsTab::Account) {
            self.open_current(cx);
        } else if self.history.current == Page::Catalog && !self.busy() {
            self.reload(cx);
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Connection {
    connected: bool,
    state: Option<String>,
    managed_by: Option<String>,
}
#[derive(Deserialize)]
struct Session {
    user: User,
}
#[derive(Deserialize)]
struct User {
    name: Option<String>,
    email: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Provider {
    provider_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Agents {
    apps: Vec<Agent>,
    mcp_url: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Agent {
    client_id: String,
    name: String,
    connected_at: Option<String>,
}

#[derive(Default)]
struct Account {
    connection: Option<Connection>,
    session: Option<Session>,
    providers: Option<Vec<Provider>>,
    agents: Option<Agents>,
}

pub(super) fn local() -> Box<dyn Screen> {
    Box::new(Account::default())
}

pub(super) async fn load(
    client: &Client,
    cloud: Option<&CloudSession>,
    agents: bool,
) -> Result<Box<dyn Screen>> {
    let mut account = Account {
        connection: Some(client.get("/v1/cloud").await?),
        ..Default::default()
    };
    if let Some(cloud) = cloud {
        account.session = cloud.get("auth/get-session").await.ok();
        if account.session.is_some() {
            account.providers = cloud.get("auth/list-accounts").await.ok();
            if agents {
                account.agents = cloud.get("connected-agents").await.ok();
            }
        }
    }
    Ok(Box::new(account))
}

impl Screen for Account {
    fn body(&self, ui: &Ui) -> Div {
        let mut rows = vec![];
        if let Some(session) = &self.session {
            let user = &session.user;
            rows.push(ui.line(
                user.name.clone().unwrap_or_else(|| "Signed in".into()),
                user.email.clone().unwrap_or_default(),
            ));
        } else if self.connection.is_some() && ui.pane.cloud.is_some() {
            rows.push(retry(ui, "session", "Couldn’t verify your Cloud session."));
        }
        if let Some(connection) = &self.connection {
            let status = if connection.connected {
                "Connected"
            } else {
                "Disconnected"
            };
            let state = connection
                .state
                .as_deref()
                .filter(|s| !s.eq_ignore_ascii_case(status))
                .unwrap_or_default();
            rows.push(ui.line("Codevisor Cloud", state.to_owned()).child(status));
            if let Some(manager) = &connection.managed_by {
                rows.push(ui.line("Managed by", "").child(manager.clone()));
            }
        }
        rows.push(ui.link(
            "profile-account",
            if ui.pane.cloud.is_some() {
                "Manage Account"
            } else {
                "Sign In"
            },
            "",
            Action::event(SettingsEvent::Account),
        ));
        rows.push(if self.connection.is_some() {
            ui.link(
                "manage-cloud",
                "Manage Connections",
                "",
                Action::go(Page::Tab(SettingsTab::Machines)),
            )
        } else {
            ui.connect("Manage connections to your machines.")
        });
        let mut view = ui.stack().child(ui.section("Account", rows));
        if self.session.is_some() {
            let mut providers = vec![];
            if let Some(linked) = &self.providers {
                for provider in linked {
                    let label = match provider.provider_id.as_str() {
                        "github" => "GitHub",
                        "apple" => "Apple",
                        "credential" => "Email and Password",
                        _ => continue,
                    };
                    providers.push(ui.line(label, "").child(ui.note("Connected")));
                }
                if providers.is_empty() {
                    providers.push(ui.empty("No connected accounts."));
                }
            } else {
                providers.push(retry(ui, "links", "Couldn’t load connected accounts."));
            }
            view = view.child(ui.section("Connected Accounts", providers));
            if ui
                .pane
                .features(ui.cx)
                .is_some_and(FeatureFlags::connected_agents)
            {
                view = view.child(self.agents(ui));
            }
        }
        view
    }
}

fn retry(ui: &Ui, id: &'static str, title: &'static str) -> Div {
    ui.line(title, "")
        .child(ui.button(id, "Retry", Action::new(SettingsPane::refresh)))
}

impl Account {
    fn agents(&self, ui: &Ui) -> Div {
        let Some(agents) = &self.agents else {
            return ui.section(
                "Connected Agents",
                vec![retry(ui, "agents", "Couldn’t load connected agents.")],
            );
        };
        let mut rows = vec![];
        if let Some(url) = agents.mcp_url.as_ref().filter(|url| action::safe_link(url)) {
            let value = url.clone();
            let copy = Action::new(move |_, cx| {
                cx.write_to_clipboard(gpui::ClipboardItem::new_string(value.clone()))
            });
            rows.push(
                ui.line("MCP URL", "Add it to Claude, ChatGPT, or any MCP client.")
                    .child(ui.button("copy-mcp", "Copy URL", copy)),
            );
        }
        for agent in &agents.apps {
            let id = agent.client_id.clone();
            let action = Action::new(move |pane, cx| {
                let Some(cloud) = pane.cloud.clone() else {
                    return;
                };
                let path = format!("connected-agents/{}", segment(&id));
                pane.run(
                    cx,
                    async move {
                        cloud.send(Method::DELETE, &path).await?;
                        Ok(())
                    },
                    |pane, (), cx| pane.saved(cx),
                );
            })
            .confirm(
                format!("Disconnect {}?", agent.name),
                "This agent will lose access to your machines.",
                "Disconnect",
            );
            rows.push(
                ui.line(
                    agent.name.clone(),
                    agent.connected_at.clone().unwrap_or_default(),
                )
                .child(ui.button(agent.client_id.clone(), "Disconnect…", action)),
            );
        }
        if agents.apps.is_empty() {
            rows.push(ui.empty("No connected agents"));
        }
        ui.section("Connected Agents", rows)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_plugin_policy_and_private_consent_use_distinct_cloud_routes() {
        let session = CloudSession::new("https://cloud.example.test:8443", "test").unwrap();
        let policy = session.plugin_policy_request().build().unwrap();
        assert_eq!(policy.method(), Method::GET);
        assert_eq!(
            policy.url().as_str(),
            "https://cloud.example.test:8443/plugins/policy"
        );
        assert!(!policy.headers().contains_key(AUTHORIZATION));

        let consent = session.plugin_consent_request().build().unwrap();
        assert_eq!(consent.method(), Method::POST);
        assert_eq!(
            consent.url().as_str(),
            "https://cloud.example.test:8443/api/plugins/consent"
        );
        assert_eq!(consent.headers()[AUTHORIZATION], "Bearer test");
    }

    #[test]
    fn cloud_credentials_require_a_trusted_origin_and_a_separate_session() {
        for origin in [
            "http://example.com",
            "https://user@example.com",
            "https://example.com/path",
            "https://example.com/?token=value",
            "file:///info",
        ] {
            assert!(CloudSession::new(origin, "token").is_err());
        }
        assert!(CloudSession::new("https://example.com", " ").is_err());
        assert!(CloudSession::new("https://example.com", "bad\nvalue").is_err());
    }
}
