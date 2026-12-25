use crate::{
    catalog::{Account, Catalog},
    cloud::{CloudSession, Consent, Device, Presence},
    hosts::SandboxHost,
    machine::{Link, Machine, NetworkAccess, Roles, Roster, ServerInfo, Stats},
    sandbox::{Project, Sandbox},
    setup::Desktop,
};
use anyhow::{Result, ensure};
use desktop_core::{Client, segment};

#[derive(Clone)]
pub(crate) struct Api {
    pub server: Client,
    pub local: Option<Client>,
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
    pub hosts: Vec<SandboxHost>,
    pub sandboxes: Vec<Sandbox>,
    pub consent: Option<Consent>,
    pub warnings: Vec<String>,
}

impl Data {
    pub fn machine(&self, id: &str) -> Option<&Machine> {
        self.machines.iter().find(|machine| machine.id == id)
    }

    pub fn sandbox(&self, id: &str) -> Option<&Sandbox> {
        let mut matches = self.sandboxes.iter().filter(|s| s.id == id);
        let item = matches.next()?;
        matches.next().is_none().then_some(item)
    }

    pub fn current(&self) -> Option<&Machine> {
        self.machines.iter().find(|m| m.is_current)
    }

    pub fn device(&self, machine: &Machine) -> Option<&Device> {
        self.presence.for_machine(machine, self.info.as_ref())
    }

    pub fn cloud_connected(&self) -> bool {
        self.info
            .as_ref()
            .is_some_and(|info| self.presence.matches(info))
    }

    pub fn set_roster(&mut self, machines: Vec<Machine>) {
        self.machines = machines;
        if let Some(server) = &self.info {
            self.presence.merge(&mut self.machines, server);
        }
    }

    pub fn enrolled(&self, id: &str) -> Option<&Machine> {
        self.machines.iter().find(|m| {
            m.can_disconnect()
                && (m.id == id || self.device(m).is_some_and(|d| d.identifies(id)))
                && self.device(m).is_none_or(|d| d.ephemeral.is_none())
        })
    }

    pub fn needs_update(&self, machine: &Machine) -> bool {
        !machine.is_current
            && machine.online
            && self.device(machine).is_some_and(|d| d.tunnel.is_none())
    }

    pub fn role_device(&self, machine: &Machine) -> Option<&str> {
        if machine.is_current {
            return self.roles.as_ref()?.machine_id.as_deref();
        }
        self.device(machine)
            .map(|device| device.device_id.as_str())
            .or_else(|| self.machine(&machine.id)?.id.strip_prefix("cloud:"))
    }

    pub fn held_roles(&self, id: &str) -> Vec<&str> {
        let (Some(roles), Some(machine)) = (&self.roles, self.machine(id)) else {
            return vec![];
        };
        let device = self.role_device(machine);
        let held = |holder: Option<&str>| holder.is_some() && holder == device;
        let local = roles
            .roles
            .iter()
            .filter(|r| (r.held && machine.is_current) || (!r.held && held(r.holder.as_deref())))
            .map(|r| r.role.as_str());
        let cloud = roles
            .cloud
            .iter()
            .filter(|r| held(r.holder.as_deref()))
            .map(|r| r.role.as_str());
        let mut names: Vec<_> = local.chain(cloud).collect();
        names.sort_unstable();
        names.dedup();
        names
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
    pub fn new(server: Client) -> Self {
        Self {
            local: (!server.is_remote()).then(|| server.clone()),
            server,
            cloud: None,
        }
    }

    pub(crate) fn local_connection(&self) -> Option<desktop_core::ConnectionId> {
        self.local
            .as_ref()
            .filter(|c| !c.is_remote())
            .map(Client::connection_id)
    }

    pub async fn network_denied(&self) -> Option<bool> {
        let server = self.local.as_ref().filter(|client| !client.is_remote())?;
        server.verify_connection().await.ok()?;
        server
            .get::<NetworkAccess>("/v1/cloud/local-network")
            .await
            .ok()
            .map(|response| response.permission == "denied")
    }

    pub fn session(&self) -> Result<&CloudSession> {
        self.cloud
            .as_ref()
            .ok_or_else(|| anyhow::anyhow!("Sign in to Codevisor Cloud."))
    }

    pub async fn cloud_identity(&self) -> Result<(ServerInfo, Presence)> {
        let cloud = self.session()?;
        let (info, presence) = tokio::try_join!(ServerInfo::load(&self.server), cloud.machines())?;
        ensure!(
            presence.matches(&info),
            "The server and Cloud account don’t match."
        );
        Ok((info, presence))
    }

    pub(super) async fn machine_context(&self) -> Data {
        let (info, presence) = tokio::join!(ServerInfo::load(&self.server), async {
            match &self.cloud {
                Some(session) => session.machines().await,
                None => Ok(Presence::default()),
            }
        });
        let mut data = Data::default();
        data.info = optional(info, "server details", &mut data.warnings);
        if let Some(presence) = optional(presence, "Cloud machine details", &mut data.warnings) {
            data.presence = presence;
            if self.cloud.is_some()
                && data
                    .info
                    .as_ref()
                    .is_some_and(|s| s.cloud_device_id.is_some())
                && !data.cloud_connected()
            {
                data.warnings.push("Couldn’t verify that this server belongs to your Cloud account. Showing server settings only.".into());
            }
        }
        data
    }

    pub async fn load(&self, sandboxes: bool) -> Result<Data> {
        if sandboxes {
            return self.load_sandboxes().await;
        }
        let mut data = if self.server.is_runner() {
            let mut data = self.machine_context().await;
            data.set_roster(Vec::new());
            data
        } else {
            self.load_machines().await?
        };
        self.load_runners(&mut data).await;
        Ok(data)
    }

    async fn load_machines(&self) -> Result<Data> {
        let (mut data, roster, link, roles) = tokio::join!(
            self.machine_context(),
            self.server.get::<Roster>("/v1/machines"),
            self.server.get::<Link>("/v1/cloud"),
            self.server.get::<Roles>("/v1/roles"),
        );
        let machines = match roster {
            Ok(roster) => roster.machines,
            Err(error) => {
                let Some(info) = data.info.as_ref().filter(|i| data.presence.matches(i)) else {
                    return Err(error);
                };
                data.warnings.push(
                    "Couldn’t load the server’s machine list. Showing Cloud machines.".into(),
                );
                vec![info.current()]
            }
        };
        data.set_roster(machines);
        data.link = optional(link, "Cloud status", &mut data.warnings);
        data.roles = optional(roles, "roles", &mut data.warnings);
        Ok(data)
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

    pub async fn projects(&self) -> Result<Vec<Project>> {
        let mut projects = self.server.get::<Vec<Project>>("/v1/projects").await?;
        projects.retain(|p| !p.is_bot);
        Ok(projects)
    }
}

pub(crate) fn path_id(id: &str) -> Result<String> {
    ensure!(
        !matches!(id, "" | "." | ".."),
        "Invalid resource identifier."
    );
    Ok(segment(id))
}

pub(super) fn optional<T>(
    result: Result<T>,
    resource: &str,
    warnings: &mut Vec<String>,
) -> Option<T> {
    match result {
        Ok(value) => Some(value),
        Err(_) => {
            warnings.push(format!("Couldn’t load {resource}."));
            None
        }
    }
}
