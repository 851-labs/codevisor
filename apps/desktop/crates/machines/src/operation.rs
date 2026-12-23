use crate::{
    api::{Api, path_id},
    catalog::{Account, Profile},
    cloud::Consent,
    fields::{Field, Invalid, Values},
    machine::{Added, Enrollment, Invite, NetworkAccess, PathPolicy, Roster, ServerInfo, is_local},
    sandbox::{Launch, Lifecycle, Sandbox},
    setup,
};
use anyhow::{Result, ensure};
use desktop_core::{Client, ServerError, checked};
use reqwest::{Method, StatusCode};
use serde::Serialize;
use serde_json::{Value, json};
use url::Url;

pub(crate) enum Operation {
    Connect(Direct),
    Invite,
    Add(Enrollment),
    Join {
        code: String,
        name: String,
    },
    Disconnect(String),
    Edit {
        device: String,
        name: String,
        icon: Option<String>,
    },
    Lan(bool),
    Desktop(setup::Action),
    Enable(u32),
    Save(Save),
    DeleteProvider(String),
    DeleteProfile(String),
    Create(Launch),
    Lifecycle {
        id: String,
        action: Lifecycle,
    },
}

pub(crate) enum Done {
    Connect(Direct),
    Invite(Invite),
    Added(Added),
    Disconnected(Roster),
    Lan { enabled: bool, denied: bool },
    Desktop(Box<setup::Outcome>),
    Enabled(Consent),
    Choose(Box<Field>),
    Refused(Invalid),
    AddedProvider(Account),
    SavedProfile(Profile),
    Created(Box<Sandbox>),
    DeletedSandbox,
    Updated,
}

impl Operation {
    pub fn progress(&self) -> &'static str {
        match self {
            Self::Connect(_) => "Checking server…",
            Self::Invite => "Creating invite…",
            Self::Add(_) => "Installing Codevisor over SSH…",
            Self::Join { .. } => "Joining account…",
            Self::Disconnect(_) => "Disconnecting machine…",
            Self::Edit { .. } | Self::Save(_) | Self::Lan(_) => "Saving…",
            Self::Desktop(
                setup::Action::Remove | setup::Action::Unshare | setup::Action::StopScreen,
            ) => "Stopping sharing…",
            Self::Desktop(_) => "Setting up the desktop…",
            Self::Enable(_) => "Enabling…",
            Self::DeleteProvider(_) | Self::DeleteProfile(_) => "Deleting…",
            Self::Create(_) => "Creating sandbox…",
            Self::Lifecycle {
                action: Lifecycle::Destroy,
                ..
            } => "Destroying sandbox…",
            Self::Lifecycle { .. } => "Updating sandbox…",
        }
    }

    pub async fn run(self, api: Api) -> Result<Done> {
        let client = &api.server;
        match self {
            Self::Connect(direct) => {
                let candidate = Client::new(&direct.origin, direct.token.clone())?;
                let _: ServerInfo = candidate.get("/v1/info").await?;
                Ok(Done::Connect(direct))
            }
            Self::Invite => Ok(Done::Invite(
                client.post("/v1/machines/invite", &json!({})).await?,
            )),
            Self::Add(enrollment) => {
                let response = client
                    .request(Method::POST, "/v1/machines/add")?
                    .timeout(enrollment.timeout())
                    .json(&enrollment)
                    .send()
                    .await?;
                Ok(Done::Added(checked(response).await?.json().await?))
            }
            Self::Join { code, name } => {
                let mut body = json!({"inviteCode":code});
                if !name.is_empty() {
                    body["machineName"] = Value::String(name);
                }
                client.post::<Value>("/v1/cloud/connect", &body).await?;
                Ok(Done::Updated)
            }
            Self::Disconnect(id) => {
                // Never let a stale picker remove the current machine or a sandbox.
                let roster = client.get::<Roster>("/v1/machines").await?;
                ensure!(
                    roster
                        .machines
                        .iter()
                        .any(|m| m.id == id && m.can_disconnect()),
                    "This machine can’t be disconnected."
                );
                Ok(Done::Disconnected(
                    client
                        .delete(&format!("/v1/machines/{}", path_id(&id)?))
                        .await?,
                ))
            }
            Self::Edit { device, name, icon } => {
                api.cloud
                    .as_ref()
                    .ok_or_else(|| anyhow::anyhow!("Sign in to Codevisor Cloud."))?
                    .rename(&device, &name, icon.as_deref())
                    .await?;
                Ok(Done::Updated)
            }
            Self::Lan(allowed) => {
                let policy: PathPolicy = client
                    .put("/v1/cloud/direct-paths", &json!({"allowed":allowed}))
                    .await?;
                let enabled = match policy.path_policy.as_deref() {
                    Some("auto" | "direct-only") => true,
                    Some("relay-only") => false,
                    _ => allowed,
                };
                let denied = enabled
                    && client
                        .get::<NetworkAccess>("/v1/cloud/local-network")
                        .await
                        .is_ok_and(|response| response.permission == "denied");
                Ok(Done::Lan { enabled, denied })
            }
            Self::Desktop(action) => Ok(Done::Desktop(Box::new(
                setup::change(client, action).await?,
            ))),
            Self::Enable(version) => {
                let cloud = api
                    .cloud
                    .as_ref()
                    .ok_or_else(|| anyhow::anyhow!("Sign in to Codevisor Cloud."))?;
                Ok(Done::Enabled(cloud.consent(Some(version)).await?))
            }
            Self::Save(save) => save.submit(&api).await,
            Self::DeleteProvider(id) => {
                let path = format!("/v1/sandbox-accounts/{}?cascade=true", path_id(&id)?);
                client.delete::<Value>(&path).await?;
                Ok(Done::Updated)
            }
            Self::DeleteProfile(id) => {
                client
                    .delete::<Value>(&format!("/v1/sandbox-profiles/{}", path_id(&id)?))
                    .await?;
                Ok(Done::Updated)
            }
            Self::Create(request) => {
                Ok(Done::Created(client.post("/v1/sandboxes", &request).await?))
            }
            Self::Lifecycle { id, action } => change_sandbox(client, id, action).await,
        }
    }
}

async fn change_sandbox(client: &Client, id: String, action: Lifecycle) -> Result<Done> {
    let path = format!("/v1/sandboxes/{}", path_id(&id)?);
    let current: Sandbox = client.get(&path).await?;
    ensure!(
        current.id == id && current.actions().contains(&action),
        "The sandbox changed. Refresh before trying again."
    );
    let suffix = match action {
        Lifecycle::Destroy => {
            client.delete::<Value>(&path).await?;
            return Ok(Done::DeletedSandbox);
        }
        Lifecycle::Restore => {
            let launch = Launch {
                profile_id: current
                    .profile_id
                    .ok_or_else(|| anyhow::anyhow!("Missing profile."))?,
                project_id: current.project_id,
                restore_from: Some(id),
                name: None,
            };
            return Ok(Done::Created(client.post("/v1/sandboxes", &launch).await?));
        }
        Lifecycle::Wake => "wake",
        Lifecycle::Pause => "pause",
        Lifecycle::Retry => "retry",
    };
    client
        .post::<Value>(&format!("{path}/{suffix}"), &json!({}))
        .await?;
    Ok(Done::Updated)
}

pub(crate) struct Direct {
    pub origin: String,
    pub token: Option<String>,
}

impl Direct {
    pub fn new(origin: &str, token: &str) -> Result<Self, &'static str> {
        let raw = origin.trim();
        let parsed = Url::parse(raw)
            .map_err(|_| "Enter the full server URL, including http:// or https://.")?;
        if !matches!(parsed.scheme(), "http" | "https")
            || !parsed.has_host()
            || parsed.username() != ""
            || parsed.password().is_some()
            || parsed.query().is_some()
            || parsed.fragment().is_some()
            || parsed.path() != "/"
            || raw.contains(char::is_control)
            || raw.contains('\\')
        {
            return Err(
                "Enter only the server origin. Use the separate token field for credentials.",
            );
        }
        let token = token.trim();
        if token.contains(char::is_control) {
            return Err("Check the connection token.");
        }
        Ok(Self {
            origin: parsed.origin().ascii_serialization(),
            token: (!token.is_empty()).then(|| token.to_owned()),
        })
    }

    pub fn unencrypted(&self) -> bool {
        self.origin.starts_with("http://") && !is_local(&self.origin)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Save {
    #[serde(skip)]
    pub id: Option<String>,
    pub provider: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    pub values: Values,
}

impl Save {
    fn endpoint(&self) -> Result<(Method, String)> {
        let collection = if self.name.is_some() {
            "sandbox-profiles"
        } else {
            "sandbox-accounts"
        };
        match &self.id {
            Some(id) => Ok((Method::PUT, format!("{collection}/{}", path_id(id)?))),
            None => Ok((Method::POST, collection.into())),
        }
    }

    async fn submit(self, api: &Api) -> Result<Done> {
        let (method, path) = self.endpoint()?;
        let response = api
            .settings_request(&self.provider, method, &path)
            .await?
            .json(&self)
            .send()
            .await?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.json::<Value>().await.unwrap_or_default();
            return Self::refusal(status, body);
        }
        if self.name.is_some() {
            return Ok(Done::SavedProfile(response.json().await?));
        }
        if self.id.is_none() {
            return Ok(Done::AddedProvider(response.json().await?));
        }
        Ok(Done::Updated)
    }

    // Never surface a provider's raw failure or response body. It may include
    // credentials. Only a structured field name or follow-up picker is needed.
    fn refusal(status: StatusCode, mut body: Value) -> Result<Done> {
        if body.get("error").is_some_and(Value::is_object) {
            body = body["error"].take();
        }
        match body["code"].as_str() {
            Some("sandboxChoiceNeeded") => {
                let field = serde_json::from_value::<Field>(body["details"]["field"].take())?;
                Ok(Done::Choose(Box::new(field)))
            }
            Some("sandboxFieldInvalid") => {
                let key = body["details"]["key"].as_str().unwrap_or_default();
                Ok(Done::Refused(Invalid::at(
                    key,
                    "Check this value and try again.",
                )))
            }
            Some("sandboxConsentNeeded") => Ok(Done::Refused(Invalid::at(
                "",
                "Sign in to Codevisor Cloud and enable Sandboxes first.",
            ))),
            _ => Err(ServerError {
                status,
                message: String::new(),
            }
            .into()),
        }
    }
}

pub(crate) fn failure(error: &anyhow::Error, fallback: &str) -> String {
    if let Some(server) = error.downcast_ref::<ServerError>() {
        let help = match server.status.as_u16() {
            400 => "Check the settings and credentials.",
            401 | 403 => "Check your sign-in and permissions.",
            404 => "This item or feature is unavailable. Refresh and try again.",
            409 => "Check the current status and your Cloud connection.",
            501 => "This server doesn’t support that action.",
            502 | 504 => "Check the remote machine and connection.",
            _ => "Try refreshing the page.",
        };
        return format!("{fallback} {help} ({})", server.status.as_u16());
    }
    if let Some(request) = error.downcast_ref::<reqwest::Error>() {
        if request.is_timeout() {
            return format!("{fallback} The request timed out. Refresh before trying again.");
        }
        if request.is_connect() {
            return format!("{fallback} Check the server address and connection.");
        }
    }
    fallback.into()
}
