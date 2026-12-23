use crate::{
    catalog::{Account, Accounts, Availability, Catalog, Profiles, Vendors, cloud_hosted},
    cloud::{CloudSession, Consent, Presence},
    fields::Options,
    machine::{Link, Machine, Roles, Roster, ServerInfo, Stats},
    sandbox::{Log, Project, Sandbox},
    setup::Desktop,
};
use anyhow::{Result, ensure};
use desktop_core::{Client, segment};
use reqwest::{Method, RequestBuilder};

#[derive(Clone)]
pub(crate) struct Api {
    pub server: Client,
    pub cloud: Option<CloudSession>,
}

#[derive(Default)]
pub(crate) struct Data {
    pub machines: Vec<Machine>,
    pub info: Option<ServerInfo>,
    pub link: Option<Link>,
    pub presence: Presence,
    pub roles: Option<Roles>,
    pub catalog: Catalog,
    pub sandboxes: Vec<Sandbox>,
    pub consent: Option<Consent>,
    pub warnings: Vec<String>,
}

impl Data {
    pub fn machine(&self, id: &str) -> Option<&Machine> {
        self.machines.iter().find(|machine| machine.id == id)
    }

    pub fn sandbox(&self, id: &str) -> Option<&Sandbox> {
        self.sandboxes.iter().find(|s| s.id == id)
    }

    pub fn current(&self) -> Option<&Machine> {
        self.machines.iter().find(|m| m.is_current)
    }

    pub fn enablement_required(&self) -> bool {
        self.consent.as_ref().is_some_and(|c| !c.agreed)
    }

    pub fn provider_added(&mut self, added: Account) {
        self.catalog.accounts.retain(|a| a.id != added.id);
        self.catalog.accounts.push(added);
    }
}

#[derive(Default)]
pub(crate) struct LocalDetail {
    pub stats: Option<Stats>,
    pub desktop: Option<Desktop>,
    pub warnings: Vec<String>,
}

impl Api {
    pub async fn load(&self, sandboxes: bool) -> Result<Data> {
        if sandboxes {
            return self.load_sandboxes().await;
        }
        let (roster, info, link, roles, presence) = tokio::join!(
            self.server.get::<Roster>("/v1/machines"),
            self.server.get::<ServerInfo>("/v1/info"),
            self.server.get::<Link>("/v1/cloud"),
            self.server.get::<Roles>("/v1/roles"),
            async {
                match &self.cloud {
                    Some(session) => session.machines().await,
                    None => Ok(Presence::default()),
                }
            },
        );
        let mut warnings = Vec::new();
        Ok(Data {
            machines: roster?.machines,
            info: optional(info, "server details", &mut warnings),
            link: optional(link, "Cloud status", &mut warnings),
            roles: optional(roles, "roles", &mut warnings),
            presence: optional(presence, "Cloud machine details", &mut warnings)
                .unwrap_or_default(),
            warnings,
            ..Data::default()
        })
    }

    async fn load_sandboxes(&self) -> Result<Data> {
        let (vendors, accounts, profiles, availability, list, machines, info, consent) = tokio::join!(
            self.server.get::<Vendors>("/v1/sandbox-providers"),
            self.server.get::<Accounts>("/v1/sandbox-accounts"),
            self.server.get::<Profiles>("/v1/sandbox-profiles"),
            self.server
                .get::<Availability>("/v1/sandbox-profiles/availability"),
            self.list(),
            self.server.get::<Roster>("/v1/machines"),
            self.server.get::<ServerInfo>("/v1/info"),
            async {
                match &self.cloud {
                    Some(session) => session.consent(None).await.map(Some),
                    None => Ok(None),
                }
            }
        );
        if accounts.is_err()
            && profiles.is_err()
            && list.is_err()
            && let Err(error) = vendors
        {
            return Err(error);
        }
        let mut warnings = Vec::new();
        let catalog = Catalog {
            vendors: optional(vendors, "sandbox vendors", &mut warnings).unwrap_or_default(),
            accounts: optional(accounts, "providers", &mut warnings)
                .map(|a| a.accounts)
                .unwrap_or_default(),
            profiles: optional(profiles, "profiles", &mut warnings)
                .map(|p| p.profiles)
                .unwrap_or_default(),
            availability: optional(availability, "profile availability", &mut warnings)
                .map(|a| a.profiles)
                .unwrap_or_default(),
        };
        Ok(Data {
            catalog,
            sandboxes: optional(list, "sandboxes", &mut warnings).unwrap_or_default(),
            machines: optional(machines, "machines", &mut warnings)
                .map(|r| r.machines)
                .unwrap_or_default(),
            info: optional(info, "server details", &mut warnings),
            consent: optional(consent, "sandbox consent", &mut warnings).flatten(),
            warnings,
            ..Data::default()
        })
    }

    pub async fn local_detail(&self, linux: bool) -> LocalDetail {
        let (stats, desktop) = tokio::join!(self.server.get::<Stats>("/v1/machine/stats"), async {
            if linux {
                self.server
                    .get::<Desktop>("/v1/desktop?screen=1")
                    .await
                    .map(Some)
            } else {
                Ok(None)
            }
        });
        let mut warnings = Vec::new();
        LocalDetail {
            stats: optional(stats, "machine usage", &mut warnings),
            desktop: optional(desktop, "desktop setup", &mut warnings).flatten(),
            warnings,
        }
    }

    pub async fn list(&self) -> Result<Vec<Sandbox>> {
        self.server.get("/v1/sandboxes").await
    }

    pub async fn details(&self, id: &str, logs: bool) -> Result<(Sandbox, Option<Log>)> {
        let path = format!("/v1/sandboxes/{}", path_id(id)?);
        let (sandbox, log) = tokio::join!(self.server.get::<Sandbox>(&path), async {
            if logs {
                self.server
                    .get::<Log>(&format!("{path}/log?last=100"))
                    .await
                    .ok()
            } else {
                None
            }
        });
        let sandbox = sandbox?;
        ensure!(sandbox.id == id, "Unexpected sandbox identifier.");
        Ok((sandbox, log))
    }

    pub async fn options(&self, id: &str) -> Result<Options> {
        self.server
            .get(&format!("/v1/sandbox-accounts/{}/maximums", path_id(id)?))
            .await
    }

    pub async fn projects(&self) -> Result<Vec<Project>> {
        let mut projects = self.server.get::<Vec<Project>>("/v1/projects").await?;
        projects.retain(|p| !p.is_bot);
        Ok(projects)
    }

    // Cloud-only profiles (for example macOS leases) require a person. Verify
    // membership before using a shell-provided session for a server resource.
    pub async fn settings_request(
        &self,
        provider: &str,
        method: Method,
        path: &str,
    ) -> Result<RequestBuilder> {
        if let Some(cloud) = &self.cloud
            && cloud_hosted(provider)
        {
            let (info, presence) =
                tokio::try_join!(self.server.get::<ServerInfo>("/v1/info"), cloud.machines())?;
            ensure!(
                presence
                    .machines
                    .iter()
                    .any(|m| Some(&m.device_id) == info.cloud_device_id.as_ref()),
                "The server and Cloud account don’t match."
            );
            return Ok(cloud.request(method, path));
        }
        self.server.request(method, &format!("/v1/{path}"))
    }
}

pub(crate) fn path_id(id: &str) -> Result<String> {
    ensure!(
        !matches!(id, "" | "." | ".."),
        "Invalid resource identifier."
    );
    Ok(segment(id))
}

fn optional<T>(result: Result<T>, resource: &str, warnings: &mut Vec<String>) -> Option<T> {
    match result {
        Ok(value) => Some(value),
        Err(_) => {
            warnings.push(format!("Couldn’t load {resource}."));
            None
        }
    }
}
