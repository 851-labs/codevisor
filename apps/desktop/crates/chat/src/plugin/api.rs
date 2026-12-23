use super::fields::{Field, web_url};
use anyhow::{Result, ensure};
use desktop_core::{Client, segment};
use desktop_transcript::question::PluginRequest;
use serde::{Deserialize, de::IgnoredAny};
use serde_json::{Value, json};
use url::Url;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Server {
    id: String,
    catalog_id: Option<String>,
    auth_type: String,
    connection_state: String,
}

impl Server {
    pub fn matches(&self, request: &PluginRequest) -> bool {
        request.server_id.as_ref() == Some(&self.id)
            || request
                .catalog_id
                .as_ref()
                .is_some_and(|id| self.catalog_id.as_ref() == Some(id))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: String,
    name: String,
    publisher: String,
    version: String,
    description: String,
    docs_url: Option<String>,
    install: Install,
    accounts: Option<Accounts>,
}

#[derive(Deserialize)]
struct Install {
    kind: String,
    command: Option<String>,
    #[serde(default)]
    args: Vec<String>,
    url: Option<String>,
    #[serde(default)]
    fields: Vec<Field>,
}

#[derive(Deserialize)]
struct Accounts {
    label: String,
    fields: Vec<Field>,
    guide: Option<IgnoredAny>,
    oauth: Option<IgnoredAny>,
}

#[derive(Deserialize)]
struct Roster {
    accounts: Vec<IgnoredAny>,
}

#[derive(Deserialize)]
struct Guide {
    title: String,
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
pub(super) struct Link {
    pub title: String,
    pub url: String,
}

#[derive(Deserialize)]
struct Detection {
    oauth: SignIn,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub(super) enum SignIn {
    Required,
    Optional,
    None,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Authorization {
    pub authorization_url: String,
    callback_scheme: Option<String>,
}

pub(super) struct Page {
    pub title: String,
    pub message: String,
    pub links: Vec<Link>,
    pub fields: Vec<Field>,
    pub operation: Operation,
}

pub(super) enum Operation {
    Install {
        id: String,
        mode: SignIn,
    },
    Account {
        id: String,
        guide_id: Option<String>,
        oauth: bool,
    },
    Mcp {
        id: String,
    },
    Callback {
        scheme: String,
    },
    Refresh,
    Close,
}

pub(super) struct Call {
    pub route: String,
    pub body: Value,
    starts_browser: bool,
}

impl Operation {
    pub fn call(
        &self,
        values: Value,
        label: Option<&str>,
        use_oauth: bool,
        remote: bool,
    ) -> Result<Call> {
        let mut body = json!({"values":values});
        let (mut route, starts_browser) = match self {
            Self::Install { id, mode } => {
                match mode {
                    SignIn::None => {}
                    SignIn::Required => body["authType"] = json!("oauth"),
                    SignIn::Optional => {
                        body["authType"] = json!(if use_oauth { "oauth" } else { "none" })
                    }
                }
                (format!("{}/install", catalog_path(id)), false)
            }
            Self::Account {
                id,
                guide_id,
                oauth,
            } => {
                if let Some(label) = label.map(str::trim).filter(|s| !s.is_empty()) {
                    body["label"] = json!(label);
                }
                let path = accounts_path(id);
                if *oauth {
                    (format!("{path}/oauth/start"), true)
                } else {
                    if let Some(account) = guide_id {
                        body["id"] = json!(account);
                    }
                    (path, false)
                }
            }
            Self::Mcp { id } => {
                body = json!({});
                (format!("/v1/mcps/{}/oauth-start", segment(id)), true)
            }
            Self::Callback { scheme } => {
                let callback = values["callbackUrl"].as_str().unwrap_or_default();
                ensure!(
                    Url::parse(callback).is_ok_and(|u| u.scheme() == scheme),
                    "Enter the callback URL for this sign-in."
                );
                body = values;
                ("/v1/plugins/oauth/complete".into(), false)
            }
            Self::Refresh | Self::Close => anyhow::bail!("There is no plugin change to submit."),
        };
        if starts_browser && remote {
            route.push_str("?crossDevice=1");
        }
        Ok(Call {
            route,
            body,
            starts_browser,
        })
    }
}

impl Call {
    pub async fn send(self, client: Client) -> Result<Option<Authorization>> {
        if self.starts_browser {
            let auth: Authorization = client.post(&self.route, &self.body).await?;
            ensure!(
                web_url(&auth.authorization_url),
                "This plugin didn’t return a valid sign-in address."
            );
            return Ok(Some(auth));
        }
        client.post::<IgnoredAny>(&self.route, &self.body).await?;
        Ok(None)
    }
}

impl Page {
    pub async fn load(client: Client, request: PluginRequest) -> Result<Self> {
        let servers: Vec<Server> = client.get("/v1/mcps").await?;
        let server = servers.into_iter().find(|s| s.matches(&request));
        let catalog = request
            .catalog_id
            .as_ref()
            .or_else(|| server.as_ref()?.catalog_id.as_ref());
        let entry = match catalog {
            Some(id) => {
                let entry: Entry = client.get(&catalog_path(id)).await?;
                ensure!(
                    &entry.id == id,
                    "The catalog entry for this plugin has changed."
                );
                Some(entry)
            }
            None => None,
        };
        let no_catalog = entry.is_none();
        let Some(server) = server else {
            return match entry {
                Some(entry) => Self::install(&client, entry).await,
                None => Ok(Self::message(&request, "Unavailable", Operation::Close)),
            };
        };
        if let Some(accounts) = entry.and_then(|e| e.accounts) {
            let roster: Roster = client.get(&accounts_path(&server.id)).await?;
            if roster.accounts.is_empty() {
                return Self::account(&client, server.id, accounts).await;
            }
        } else if server.auth_type == "oauth" || request.auth == "mcpOAuth" {
            if server.connection_state != "connected" {
                return Ok(Self::message(
                    &request,
                    "Sign in to connect this plugin.",
                    Operation::Mcp { id: server.id },
                ));
            }
        } else if matches!(request.auth.as_str(), "fields" | "oauth2") && no_catalog {
            return Ok(Self::message(
                &request,
                "Account setup is unavailable for this plugin.",
                Operation::Close,
            ));
        }
        Ok(Self::message(&request, "Connected", Operation::Close))
    }

    fn message(request: &PluginRequest, message: &str, operation: Operation) -> Self {
        Self {
            title: request.name.clone(),
            message: message.into(),
            fields: Vec::new(),
            links: Vec::new(),
            operation,
        }
    }

    async fn install(client: &Client, entry: Entry) -> Result<Self> {
        let mode = if entry.install.kind == "remote" {
            let path = format!("{}/sign-in", catalog_path(&entry.id));
            client.get::<Detection>(&path).await?.oauth
        } else {
            SignIn::None
        };
        let mut message = format!(
            "{} · {}\n{}",
            entry.publisher, entry.version, entry.description
        );
        if let Some(command) = entry.install.command {
            let arguments = entry.install.args.join(" ");
            message.push_str(&format!("\n\nThis plugin runs a command on the chat machine. Only install software you trust.\n{command} {arguments}"));
        }
        if let Some(url) = entry.install.url {
            message.push_str(&format!("\n\n{url}"));
        }
        let links = entry
            .docs_url
            .into_iter()
            .map(|url| Link {
                title: "Documentation".into(),
                url,
            })
            .collect();
        Ok(Self {
            title: format!("Add {}", entry.name),
            message,
            links,
            fields: entry.install.fields,
            operation: Operation::Install { id: entry.id, mode },
        })
    }

    async fn account(client: &Client, id: String, accounts: Accounts) -> Result<Self> {
        let mut title = accounts.label;
        let mut message = String::new();
        let mut links = Vec::new();
        let guide_id = if accounts.guide.is_some() {
            let account = Uuid::new_v4().to_string();
            let path = format!("{}/{account}/guide", accounts_path(&id));
            let guide: Guide = client.get(&path).await?;
            title = guide.title;
            message = guide.summary;
            for (index, step) in guide.steps.into_iter().enumerate() {
                message.push_str(&format!(
                    "\n\n{}. {}\n{}",
                    index + 1,
                    step.title,
                    step.detail
                ));
                if let Some(hint) = step.hint {
                    message.push_str(&format!("\n{hint}"));
                }
                links.extend(step.link);
            }
            Some(account)
        } else {
            None
        };
        Ok(Self {
            title,
            message,
            links,
            fields: accounts.fields,
            operation: Operation::Account {
                id,
                guide_id,
                oauth: accounts.oauth.is_some(),
            },
        })
    }

    pub fn browser(request: &PluginRequest, auth: Authorization) -> Self {
        let mut page = Self::message(
            request,
            "Complete authorization in your browser, then return here.",
            Operation::Refresh,
        );
        page.links.push(Link {
            title: "Open in Browser".into(),
            url: auth.authorization_url,
        });
        if let Some(scheme) = auth.callback_scheme {
            page.operation = Operation::Callback { scheme };
            page.fields.push(Field::callback());
        }
        page
    }
}

fn catalog_path(id: &str) -> String {
    format!("/v1/plugins/catalog/{}", segment(id))
}

fn accounts_path(id: &str) -> String {
    format!("/v1/plugins/{}/accounts", segment(id))
}
