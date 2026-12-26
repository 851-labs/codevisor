use crate::{
    api::{Api, path_id},
    catalog::{Account, Profile},
    cloud::Consent,
    fields::{Field, Invalid, Values},
    invite::{self, Invite, InviteCode},
    machine::{Added, Enrollment, PathPolicy, ServerInfo, is_local, origin_url},
    removal::Removal,
    sandbox::{Launch, Lifecycle, Sandbox},
    sandbox_api::Source,
    setup,
};
use anyhow::{Result, ensure};
use desktop_core::{Client, ServerError, checked};
use reqwest::{Method, StatusCode};
use serde::Serialize;
use serde_json::{Value, json};

pub(crate) enum Operation {
    Connect(Direct),
    Invite,
    Add(Enrollment),
    Join {
        code: InviteCode,
        name: String,
    },
    Disconnect(Removal),
    Edit {
        machine: String,
        device: String,
        name: String,
        icon: Option<String>,
    },
    Lan(bool),
    Desktop(setup::Action),
    ContinueSetup(setup::Progress),
    Enable(u32),
    Save(Save),
    DeleteProvider(String),
    DeleteProfile(String),
    Create(Launch),
    Lifecycle {
        target: std::sync::Arc<Sandbox>,
        action: Lifecycle,
        profile: Option<std::sync::Arc<Profile>>,
    },
}

pub(crate) enum Done {
    Connect(Direct),
    Invite(Invite),
    Added(Added),
    Joined,
    Disconnected(Removal),
    Lan { denied: bool },
    Desktop(Box<setup::Outcome>),
    Enabled(Consent),
    Choose(Box<Field>),
    Refused(Invalid),
    AddedProvider(Account),
    SavedProfile(Profile),
    Created(Box<Sandbox>),
    ChangedSandbox(Box<Sandbox>),
    DeletedSandbox(String),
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
            Self::Desktop(setup::Action::SetUp) => "Checking desktop…",
            Self::Desktop(setup::Action::ShareScreen) => "Sharing screen…",
            Self::Desktop(setup::Action::InstallScreenPackages) => {
                "Installing screen sharing packages…"
            }
            Self::Desktop(_) => "Replacing desktop…",
            Self::ContinueSetup(progress) => progress.label(),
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

    pub async fn run(self, api: Api, source: Source) -> Result<Done> {
        api.server.verify_development_server().await?;
        if source == Source::Cloud
            || (api.cloud.is_some() && matches!(self, Self::Invite | Self::Add(_)))
        {
            api.cloud_identity().await?;
        }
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
                let added: Added = checked(response).await?.json().await?;
                ensure!(
                    !added.machine.id.trim().is_empty() && added.machine.can_disconnect(),
                    "Unexpected machine response."
                );
                Ok(Done::Added(added))
            }
            Self::Join { code, name } => {
                invite::join(client, code, &name).await?;
                Ok(Done::Joined)
            }
            Self::Disconnect(target) => {
                target.run(&api).await?;
                Ok(Done::Disconnected(target))
            }
            Self::Edit {
                machine,
                device,
                name,
                icon,
            } => {
                let (info, presence) = api.cloud_identity().await?;
                let current = info.cloud_device_id.as_deref() == Some(device.as_str());
                ensure!(
                    presence.machines.iter().any(|d| d.device_id == device
                        && d.ephemeral.is_none()
                        && if current {
                            machine == info.id
                        } else {
                            d.identifies(&machine)
                        }),
                    "This machine changed."
                );
                api.session()?
                    .rename(&device, &name, icon.as_deref())
                    .await?;
                Ok(Done::Updated)
            }
            Self::Lan(allowed) => {
                let local = api
                    .local
                    .as_ref()
                    .filter(|client| !client.is_remote())
                    .ok_or_else(|| anyhow::anyhow!("A local Codevisor server is required."))?;
                local.verify_connection().await?;
                let policy: PathPolicy = local
                    .put("/v1/cloud/direct-paths", &json!({"allowed":allowed}))
                    .await?;
                ensure!(
                    policy.accepts(allowed),
                    "The server retained another tunnel policy."
                );
                let denied = allowed && api.network_denied().await == Some(true);
                Ok(Done::Lan { denied })
            }
            Self::Desktop(action) => Ok(Done::Desktop(Box::new(
                setup::change(client, action).await?,
            ))),
            Self::ContinueSetup(progress) => {
                Ok(Done::Desktop(Box::new(progress.advance(client).await?)))
            }
            Self::Enable(version) => {
                let cloud = api.session()?;
                Ok(Done::Enabled(cloud.consent(Some(version)).await?))
            }
            Self::Save(save) => save.submit(&api, source).await,
            Self::DeleteProvider(id) => {
                let path = format!("sandbox-accounts/{}?cascade=true", path_id(&id)?);
                source.delete(&api, &path).await?;
                Ok(Done::Updated)
            }
            Self::DeleteProfile(id) => {
                source
                    .delete(&api, &format!("sandbox-profiles/{}", path_id(&id)?))
                    .await?;
                Ok(Done::Updated)
            }
            Self::Create(request) => create_sandbox(&api, source, request).await,
            Self::Lifecycle {
                target,
                action,
                profile,
            } => change_sandbox(&api, source, &target, action, profile.as_deref()).await,
        }
    }
}

async fn create_sandbox(api: &Api, source: Source, request: Launch) -> Result<Done> {
    let created = source.post(api, "sandboxes", &request).await?;
    path_id(&created.id)?;
    ensure!(
        created.project_id == request.project_id
            && created.profile_id.as_ref() == Some(&request.profile_id),
        "Unexpected sandbox response."
    );
    Ok(Done::Created(Box::new(created)))
}

async fn change_sandbox(
    api: &Api,
    source: Source,
    target: &Sandbox,
    action: Lifecycle,
    profile: Option<&Profile>,
) -> Result<Done> {
    let id = target.id.clone();
    let path = format!("sandboxes/{}", path_id(&id)?);
    let current = source.sandbox(api, &id).await?;
    ensure!(
        target.matches_review(&current) && current.actions().contains(&action),
        "The sandbox changed. Refresh before trying again."
    );
    if source == Source::Server {
        api.server.verify_connection().await?;
    }
    let suffix = match action {
        Lifecycle::Destroy => {
            source.delete(api, &path).await?;
            return Ok(Done::DeletedSandbox(id));
        }
        Lifecycle::Restore => {
            let reviewed = profile.ok_or_else(|| anyhow::anyhow!("Missing restore profile."))?;
            let (records, profiles) = tokio::try_join!(source.list(api), source.profiles(api))?;
            ensure!(
                current.unique_archive(&records)
                    && current.restore_profile(&profiles) == Some(reviewed),
                "This workspace changed or is already being restored. Refresh Sandboxes."
            );
            let restored = source
                .reserve(api, &current.restore_request()?, source == Source::Cloud)
                .await?;
            path_id(&restored.id)?;
            ensure!(
                current.accepts_restore(&restored) && restored.account_id == reviewed.account_id,
                "Couldn’t confirm this workspace was restored. Check Sandboxes before trying again."
            );
            return Ok(Done::Created(Box::new(restored)));
        }
        Lifecycle::Wake => "wake",
        Lifecycle::Pause => "pause",
        Lifecycle::Retry => "retry",
    };
    let mut updated = source
        .post(api, &format!("{path}/{suffix}"), &json!({}))
        .await?;
    ensure!(updated.id == id, "Unexpected sandbox identifier.");
    if action == Lifecycle::Pause {
        updated.requested_pause(chrono::Utc::now());
    }
    Ok(Done::ChangedSandbox(Box::new(updated)))
}

pub(crate) struct Direct {
    pub origin: String,
    pub token: Option<String>,
}

impl Direct {
    pub fn new(origin: &str, token: &str) -> Result<Self, &'static str> {
        let parsed = origin_url(origin)
            .ok_or("Enter an HTTP or HTTPS server address without a path or credentials.")?;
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
    pub password: Option<crate::profile_password::ProfilePassword>,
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

    async fn submit(self, api: &Api, source: Source) -> Result<Done> {
        let (method, path) = self.endpoint()?;
        if let Some(password) = &self.password
            && let Some(refused) = password.check(api, source, &self).await?
        {
            return Ok(refused);
        }
        let response = source
            .request(api, method, &path)?
            .json(&self)
            .send()
            .await?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.json::<Value>().await.unwrap_or_default();
            return Self::refusal(status, body);
        }
        if self.name.is_some() {
            let mut profile: Profile = response.json().await?;
            ensure!(
                profile.provider == self.provider
                    && self.id.as_ref().is_none_or(|id| id == &profile.id)
                    && profile.account_id == self.account_id,
                "Unexpected profile response."
            );
            profile.source = source;
            if self
                .password
                .as_ref()
                .is_some_and(|p| !p.confirmed(&self, &profile))
            {
                return Ok(Done::Refused(Invalid::at(
                    "password",
                    "The provider didn’t confirm the password. Reopen this profile and check its settings.",
                )));
            }
            return Ok(Done::SavedProfile(profile));
        }
        let mut provider: Account = response.json().await?;
        ensure!(
            provider.provider == self.provider
                && self.id.as_ref().is_none_or(|id| id == &provider.id),
            "Unexpected provider response."
        );
        if self.id.is_none() {
            provider.source = source;
            return Ok(Done::AddedProvider(provider));
        }
        Ok(Done::Updated)
    }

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_provider_and_profile_endpoints_use_the_right_collection_and_escaped_id() {
        let mut save = Save {
            password: None,
            id: None,
            provider: "daytona".into(),
            label: None,
            name: None,
            account_id: None,
            values: Values::new(),
        };
        assert_eq!(
            save.endpoint().unwrap(),
            (Method::POST, "sandbox-accounts".into())
        );
        save.id = Some("a/b".into());
        assert_eq!(
            save.endpoint().unwrap(),
            (Method::PUT, "sandbox-accounts/a%2Fb".into())
        );
        save.name = Some("Profile".into());
        assert_eq!(
            save.endpoint().unwrap(),
            (Method::PUT, "sandbox-profiles/a%2Fb".into())
        );
        assert!(serde_json::to_value(&save).unwrap().get("id").is_none());
    }

    #[test]
    fn structured_refusals_preserve_choices_and_identify_invalid_fields_without_showing_raw_errors()
    {
        let body = json!({"error":"private","code":"sandboxChoiceNeeded","details":{"field":{
            "key":"teamId","label":"Team","type":"choice","required":true,
            "choices":[{"value":"one","label":"First"}]
        }}});
        let Ok(Done::Choose(field)) = Save::refusal(StatusCode::CONFLICT, body) else {
            panic!("missing offer");
        };
        assert_eq!(field.choices.unwrap()[0].label, "First");
        let body = json!({"error":{"code":"sandboxFieldInvalid","message":"private","details":{"key":"memory"}}});
        let Ok(Done::Refused(invalid)) = Save::refusal(StatusCode::BAD_REQUEST, body) else {
            panic!("unrecognized refusal");
        };
        assert_eq!(invalid.key, "memory");
        assert!(!invalid.message.contains("private"));
    }
}
