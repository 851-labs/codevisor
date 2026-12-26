use crate::{
    api::{Api, Data, optional, path_id},
    catalog::{Accounts, Availability, Catalog, Profile, Profiles, Vendors, cloud_hosted},
    fields::Options,
    machine::Roster,
    operation::Operation,
    sandbox::{Log, Sandbox},
};
use anyhow::{Result, ensure};
use desktop_core::checked;
use reqwest::{Method, RequestBuilder, Response, StatusCode};
use serde::{Serialize, de::DeserializeOwned};
use std::collections::HashSet;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Source {
    #[default]
    Server,
    Cloud,
}

impl Source {
    pub(super) async fn availability(self, api: &Api) -> Result<Availability> {
        self.get(api, "sandbox-profiles/availability").await
    }

    pub fn for_operation(op: &Operation, data: &Data, signed_in: bool) -> Option<Self> {
        match op {
            Operation::Enable(_) => Some(Self::Cloud),
            Operation::Save(save) if cloud_hosted(&save.provider) && signed_in => Some(Self::Cloud),
            Operation::DeleteProvider(id) => data.catalog.account(id).map(|a| a.source),
            Operation::DeleteProfile(id) => data.catalog.profile(id).map(|p| p.source),
            Operation::Create(request) => {
                data.catalog.profile(&request.profile_id).map(|p| p.source)
            }
            Operation::Lifecycle {
                target,
                action,
                profile,
            } => data.lifecycle_source(target, *action, profile.as_deref(), signed_in),
            _ => Some(Self::Server),
        }
    }

    pub fn request(self, api: &Api, method: Method, path: &str) -> Result<RequestBuilder> {
        match self {
            Self::Server => api.server.request(method, &format!("/v1/{path}")),
            Self::Cloud => Ok(api.session()?.request(method, path)),
        }
    }

    async fn get<T: DeserializeOwned>(self, api: &Api, path: &str) -> Result<T> {
        let response = self.request(api, Method::GET, path)?.send().await?;
        Ok(checked(response).await?.json().await?)
    }

    pub async fn delete(self, api: &Api, path: &str) -> Result<()> {
        let response = self.request(api, Method::DELETE, path)?.send().await?;
        checked(response).await?;
        Ok(())
    }

    pub async fn post(self, api: &Api, path: &str, body: &impl Serialize) -> Result<Sandbox> {
        self.write(api, Method::POST, path, body).await
    }

    pub(super) async fn reserve(
        self,
        api: &Api,
        body: &impl Serialize,
        hosted: bool,
    ) -> Result<Sandbox> {
        let request = self.request(api, Method::POST, "sandboxes")?.json(body);
        let response = checked(request.send().await?).await?;
        let expected = if hosted {
            StatusCode::CREATED
        } else {
            StatusCode::ACCEPTED
        };
        ensure!(
            response.status() == expected,
            "Couldn’t confirm sandbox creation."
        );
        self.record(response).await
    }

    pub(super) async fn write(
        self,
        api: &Api,
        method: Method,
        path: &str,
        body: &impl Serialize,
    ) -> Result<Sandbox> {
        let response = self.request(api, method, path)?.json(body).send().await?;
        self.record(checked(response).await?).await
    }

    async fn record(self, response: Response) -> Result<Sandbox> {
        let mut sandbox: Sandbox = response.json().await?;
        sandbox.source = self;
        Ok(sandbox)
    }

    pub(super) async fn profile_catalog(self, api: &Api) -> Result<Catalog> {
        let loaded = Snapshot::load(api, self, Scope::Profiles).await;
        Ok(Catalog {
            vendors: loaded.vendors?,
            accounts: loaded.accounts?.accounts,
            profiles: loaded.profiles?.profiles,
            availability: loaded.availability?.profiles,
        })
    }

    pub async fn options(self, api: &Api, id: &str) -> Result<Options> {
        self.get(api, &format!("sandbox-accounts/{}/maximums", path_id(id)?))
            .await
    }

    pub async fn sandbox(self, api: &Api, id: &str) -> Result<Sandbox> {
        let mut sandbox: Sandbox = self
            .get(api, &format!("sandboxes/{}", path_id(id)?))
            .await?;
        ensure!(sandbox.id == id, "Unexpected sandbox identifier.");
        sandbox.source = self;
        Ok(sandbox)
    }

    pub async fn details(self, api: &Api, id: &str, logs: bool) -> Result<(Sandbox, Option<Log>)> {
        let path = format!("sandboxes/{}/log?last=100", path_id(id)?);
        let (sandbox, log) = tokio::join!(self.sandbox(api, id), async {
            if logs {
                self.get(api, &path).await.ok()
            } else {
                None
            }
        });
        Ok((sandbox?, log))
    }

    pub(super) async fn list(self, api: &Api) -> Result<Vec<Sandbox>> {
        self.load_list(self.request(api, Method::GET, "sandboxes")?)
            .await
    }

    async fn load_list(self, request: RequestBuilder) -> Result<Vec<Sandbox>> {
        let mut list: Vec<Sandbox> = checked(request.send().await?).await?.json().await?;
        for sandbox in &mut list {
            sandbox.source = self;
        }
        Ok(list)
    }

    pub(super) async fn profiles(self, api: &Api) -> Result<Vec<Profile>> {
        let mut list: Profiles = self.get(api, "sandbox-profiles").await?;
        for profile in &mut list.profiles {
            profile.source = self;
        }
        Ok(list.profiles)
    }
}

impl crate::CloudSession {
    pub(crate) async fn sandbox(&self, id: &str) -> Result<Sandbox> {
        let response = self
            .request(Method::GET, &format!("sandboxes/{}", path_id(id)?))
            .send()
            .await?;
        let row = Source::Cloud.record(checked(response).await?).await?;
        ensure!(row.id == id, "Unexpected sandbox identifier.");
        Ok(row)
    }

    pub(crate) async fn wake_sandbox(&self, id: &str) -> Result<Sandbox> {
        let response = self
            .request(Method::POST, &format!("sandboxes/{}/wake", path_id(id)?))
            .json(&serde_json::json!({}))
            .send()
            .await?;
        Source::Cloud.record(checked(response).await?).await
    }

    pub(crate) async fn sandboxes(&self) -> Result<Vec<Sandbox>> {
        Source::Cloud
            .load_list(self.request(Method::GET, "sandboxes"))
            .await
    }
}

#[derive(Clone, Copy)]
pub(super) enum Scope {
    Choices,
    Profiles,
    Settings,
}

fn unsupported(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<desktop_core::ServerError>()
        .is_some_and(|error| error.status == StatusCode::NOT_IMPLEMENTED)
}

fn supplement<T>(local: Result<T>, resource: &str, warnings: &mut Vec<String>) -> Option<T> {
    match local {
        Err(error) if unsupported(&error) => None,
        other => optional(other, resource, warnings),
    }
}

struct Snapshot {
    vendors: Result<Vendors>,
    accounts: Result<Accounts>,
    profiles: Result<Profiles>,
    availability: Result<Availability>,
    sandboxes: Result<Vec<Sandbox>>,
}

impl Snapshot {
    async fn load(api: &Api, source: Source, scope: Scope) -> Self {
        let (vendors, accounts, profiles, availability, sandboxes) = tokio::join!(
            source.get(api, "sandbox-providers"),
            source.get(api, "sandbox-accounts"),
            source.get(api, "sandbox-profiles"),
            async {
                match scope {
                    Scope::Choices => Ok(Availability {
                        profiles: Vec::new(),
                    }),
                    Scope::Settings | Scope::Profiles => source.availability(api).await,
                }
            },
            async {
                match scope {
                    Scope::Choices | Scope::Profiles => Ok(Vec::new()),
                    Scope::Settings => source.list(api).await,
                }
            },
        );
        Self {
            vendors,
            accounts,
            profiles,
            availability,
            sandboxes,
        }
    }

    fn with_cloud_sources(mut self) -> Self {
        if let Ok(accounts) = &mut self.accounts {
            for account in &mut accounts.accounts {
                account.source = Source::Cloud;
            }
        }
        if let Ok(profiles) = &mut self.profiles {
            for profile in &mut profiles.profiles {
                profile.source = Source::Cloud;
            }
        }
        self
    }

    fn merge(mut self, cloud: Self, warnings: &mut Vec<String>) -> Self {
        let cloud = cloud.with_cloud_sources();
        if let Some(hosted) = optional(cloud.vendors, "Cloud sandbox vendors", warnings) {
            let mut vendors =
                supplement(self.vendors, "local sandbox vendors", warnings).unwrap_or_default();
            vendors.providers.retain(|v| !cloud_hosted(&v.id));
            vendors.providers.extend(hosted.providers);
            self.vendors = Ok(vendors);
        }
        if let Some(cloud) = optional(cloud.accounts, "Cloud providers", warnings) {
            let local = supplement(self.accounts, "local providers", warnings)
                .map(|r| r.accounts)
                .unwrap_or_default();
            self.accounts = Ok(Accounts {
                accounts: merged(cloud.accounts, local, |a| &a.id),
            });
        }
        if let Some(cloud) = optional(cloud.profiles, "Cloud profiles", warnings) {
            let local = supplement(self.profiles, "local profiles", warnings)
                .map(|r| r.profiles)
                .unwrap_or_default();
            self.profiles = Ok(Profiles {
                profiles: merged(cloud.profiles, local, |p| &p.id),
            });
        }
        if let Some(cloud) = optional(cloud.availability, "Cloud profile availability", warnings) {
            let local = supplement(self.availability, "local profile availability", warnings)
                .map(|r| r.profiles)
                .unwrap_or_default();
            self.availability = Ok(Availability {
                profiles: merged(cloud.profiles, local, |a| &a.profile_id),
            });
        }
        if let Some(hosted) = optional(cloud.sandboxes, "Cloud sandboxes", warnings) {
            let local = supplement(self.sandboxes, "local sandboxes", warnings).unwrap_or_default();
            self.sandboxes = Ok(merged(hosted, local, |s| &s.id));
        }
        self
    }

    fn apply(self, data: &mut Data) -> Result<()> {
        if self.accounts.is_err()
            && self.profiles.is_err()
            && self.sandboxes.is_err()
            && let Err(error) = self.vendors
        {
            return Err(error);
        }
        let warnings = &mut data.warnings;
        data.catalog = Catalog {
            vendors: optional(self.vendors, "sandbox vendors", warnings).unwrap_or_default(),
            accounts: optional(self.accounts, "providers", warnings)
                .map(|a| a.accounts)
                .unwrap_or_default(),
            profiles: optional(self.profiles, "profiles", warnings)
                .map(|p| p.profiles)
                .unwrap_or_default(),
            availability: optional(self.availability, "profile availability", warnings)
                .map(|a| a.profiles)
                .unwrap_or_default(),
        };
        data.sandboxes = optional(self.sandboxes, "sandboxes", warnings).unwrap_or_default();
        Ok(())
    }
}

impl Api {
    async fn cloud_settings(&self, scope: Scope) -> (Data, Option<Snapshot>) {
        let mut data = self.machine_context().await;
        let Some(cloud) = self.cloud.as_ref().filter(|_| data.cloud_connected()) else {
            return (data, None);
        };
        let (hosted, consent) = tokio::join!(
            Snapshot::load(self, Source::Cloud, scope),
            cloud.consent(None)
        );
        data.consent = optional(consent, "sandbox consent", &mut data.warnings);
        (data, Some(hosted))
    }

    pub(super) async fn load_sandboxes(&self) -> Result<Data> {
        self.sandbox_data(Scope::Settings).await
    }

    pub(super) async fn sandbox_data(&self, scope: Scope) -> Result<Data> {
        if self.server.is_runner() {
            let (mut data, hosted) = self.cloud_settings(scope).await;
            let hosted = hosted
                .ok_or_else(|| anyhow::anyhow!("Couldn’t verify this sandbox’s Cloud account."))?;
            data.set_roster(Vec::new());
            hosted.with_cloud_sources().apply(&mut data)?;
            return Ok(data);
        }
        let (mut settings, roster, (mut data, hosted)) = tokio::join!(
            Snapshot::load(self, Source::Server, scope),
            self.server.get::<Roster>("/v1/machines"),
            self.cloud_settings(scope),
        );
        let machines = optional(roster, "machines", &mut data.warnings)
            .map(|r| r.machines)
            .unwrap_or_default();
        data.set_roster(machines);
        if let Some(hosted) = hosted {
            settings = settings.merge(hosted, &mut data.warnings);
        }
        settings.apply(&mut data)?;
        Ok(data)
    }

    pub async fn list(&self, cloud: bool) -> Result<SandboxUpdate> {
        if self.server.is_runner() {
            ensure!(cloud, "Couldn’t verify this sandbox’s Cloud account.");
            return Source::Cloud.list(self).await.map(SandboxUpdate::All);
        }
        if !cloud {
            return Source::Server.list(self).await.map(SandboxUpdate::All);
        }
        let (here, there) = tokio::join!(Source::Server.list(self), Source::Cloud.list(self));
        SandboxUpdate::combine(here, there)
    }
}

pub(crate) enum SandboxUpdate {
    All(Vec<Sandbox>),
    ServerOnly(Vec<Sandbox>),
    CloudOnly(Vec<Sandbox>),
}

impl SandboxUpdate {
    fn combine(local: Result<Vec<Sandbox>>, hosted: Result<Vec<Sandbox>>) -> Result<Self> {
        match (local, hosted) {
            (Ok(local), Ok(hosted)) => Ok(Self::All(merged(hosted, local, |s| &s.id))),
            (Ok(local), Err(_)) => Ok(Self::ServerOnly(local)),
            (Err(error), Ok(hosted)) if unsupported(&error) => Ok(Self::All(hosted)),
            (Err(_), Ok(hosted)) => Ok(Self::CloudOnly(hosted)),
            (Err(error), Err(_)) => Err(error),
        }
    }

    pub fn apply(self, previous: &[Sandbox]) -> (Vec<Sandbox>, Option<String>) {
        let cached = |source| {
            previous
                .iter()
                .filter(|s| s.source == source)
                .cloned()
                .collect()
        };
        match self {
            Self::All(current) => (current, None),
            Self::ServerOnly(local) => (
                merged(cached(Source::Cloud), local, |s| &s.id),
                Some("Couldn’t refresh Cloud sandboxes. Their status may be out of date.".into()),
            ),
            Self::CloudOnly(hosted) => (
                merged(hosted, cached(Source::Server), |s| &s.id),
                Some("Couldn’t refresh local sandboxes. Their status may be out of date.".into()),
            ),
        }
    }
}

fn merged<T>(cloud: Vec<T>, machine: Vec<T>, key: impl Fn(&T) -> &str) -> Vec<T> {
    let mut seen = HashSet::new();
    cloud
        .into_iter()
        .chain(machine)
        .filter(|item| seen.insert(key(item).to_owned()))
        .collect()
}

#[cfg(test)]
#[path = "tests/routing.rs"]
mod tests;
