use std::{
    future::Future,
    pin::Pin,
    sync::{Arc, OnceLock, Weak},
};

use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, ConnectionId, navigation, sync};
use serde::Deserialize;

mod projects;
pub(crate) use projects::ProjectRoutes;

#[cfg(test)]
mod tests;

const CHANGED: &str = "The machine connection changed. Reopen the project picker.";

type Instance = OnceLock<Identity>;
type Machine = (String, String, Client);

pub trait RepositoryHost: Send + Sync + 'static {
    fn server_id(&self) -> &str;
    fn name(&self) -> &str;
    fn client(&self) -> &Client;
    fn available(&self) -> bool;
    fn verify_installation(&self) -> Pin<Box<dyn Future<Output = Result<String>> + Send + '_>>;
}

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Identity {
    id: String,
    machine_id: Option<String>,
}

#[derive(Clone)]
pub(crate) struct Route {
    pub id: Option<String>,
    pub name: Option<String>,
    pub client: Client,
    instance: Arc<Instance>,
    expected: Option<Arc<navigation::Machine>>,
    authorization: Option<Arc<dyn RepositoryHost>>,
    grant: Weak<()>,
}

pub(crate) struct Routes {
    home: ConnectionId,
    pub current: Route,
    hosts: Vec<Host>,
}

#[derive(Clone)]
pub(crate) struct Host {
    pub route: Route,
    grant: Arc<()>,
}

impl Routes {
    pub fn pinned_pair(
        (composer, source): (navigation::Machine, Client),
        (host, target): (navigation::Machine, Client),
    ) -> Result<(Self, Route)> {
        let home = source.connection_id();
        let destination = target.connection_id();
        let shared = home == destination;
        let mut choices = vec![(composer.id.clone(), composer.name.clone(), source)];
        if shared {
            ensure!(
                composer.id == host.id
                    && composer.machine_id == host.machine_id
                    && composer.name == host.name,
                "{CHANGED}"
            );
        } else {
            let first = composer.machine_id.as_deref().context(CHANGED)?;
            let second = host.machine_id.as_deref().context(CHANGED)?;
            ensure!(!first.eq_ignore_ascii_case(second), "{CHANGED}");
            choices.push((host.id.clone(), host.name.clone(), target));
        }

        let mut hosts = verified_hosts(&choices, &[]);
        let mut pin = |id, machine| -> Result<Route> {
            let host = hosts
                .iter_mut()
                .find(|host| host.route.client.connection_id() == id)
                .context(CHANGED)?;
            host.route.pin(machine)?;
            Ok(host.route.clone())
        };
        let current = pin(home, composer)?;
        let target = if shared {
            current.clone()
        } else {
            pin(destination, host)?
        };
        Ok((
            Self {
                home,
                current,
                hosts,
            },
            target,
        ))
    }

    pub fn new(client: Client, machine: Option<String>) -> Self {
        let home = client.connection_id();
        let host = Host::new(client, machine, None);
        Self {
            home,
            current: host.route.clone(),
            hosts: vec![host],
        }
    }

    pub fn replace(&mut self, routes: Vec<Machine>) -> bool {
        if !self.current.live() {
            return false;
        }
        let existing = std::mem::take(&mut self.hosts);
        let hosts = verified_hosts(&routes, &existing);

        let retained = |old: &Route| {
            hosts.iter().find(|host| {
                host.route.client.connection_id() == old.client.connection_id()
                    && (old.id.is_none() || old.id == host.route.id)
            })
        };
        let home = existing
            .iter()
            .find(|host| host.route.client.connection_id() == self.home);
        if home.and_then(|home| retained(&home.route)).is_none() {
            return true;
        }
        let Some(current) = retained(&self.current) else {
            return true;
        };
        self.current = current.route.clone();
        let changed = hosts.len() != existing.len()
            || hosts
                .iter()
                .zip(&existing)
                .any(|(a, b)| !a.route.same(&b.route));
        self.hosts = hosts;
        changed
    }

    pub fn choices(&self) -> Vec<Route> {
        self.hosts.iter().map(|host| host.route.clone()).collect()
    }

    pub fn revoke(&mut self) {
        self.hosts.clear();
    }

    pub fn peers(&self) -> Vec<Route> {
        self.hosts
            .iter()
            .filter(|host| !host.route.same(&self.current))
            .map(|host| host.route.clone())
            .collect()
    }

    pub fn select(&mut self, target: &Route) -> bool {
        if target.same(&self.current) || !self.hosts.iter().any(|host| host.route.same(target)) {
            return false;
        }
        for host in &mut self.hosts {
            if host.route.same(&self.current) {
                host.grant = Arc::new(());
                host.route.grant = Arc::downgrade(&host.grant);
            }
        }
        self.current = target.clone();
        true
    }
}

impl Host {
    pub(crate) fn repository(access: impl RepositoryHost) -> Result<Self> {
        let client = access.client();
        let id = access.server_id();
        ensure!(
            access.available() && valid_id(id) && !client.is_runner(),
            "{CHANGED}"
        );
        let mut host = Self::new(
            client.clone(),
            Some(id.to_owned()),
            Some(access.name().to_owned()),
        );
        host.route.authorization = Some(Arc::new(access));
        Ok(host)
    }

    fn new(client: Client, id: Option<String>, name: Option<String>) -> Self {
        let grant = Arc::new(());
        let route = Route {
            client,
            id,
            name,
            instance: Arc::new(Instance::new()),
            expected: None,
            authorization: None,
            grant: Arc::downgrade(&grant),
        };
        Self { route, grant }
    }
}

impl Route {
    fn pin(&mut self, expected: navigation::Machine) -> Result<()> {
        let client = self.checked()?;
        ensure!(
            self.id.as_ref() == Some(&expected.id)
                && expected.machine_id.as_deref().is_some_and(valid_id)
                && !client.is_runner()
                && client.machine_scope(&expected).is_some(),
            "{CHANGED}"
        );
        self.identify(Identity {
            id: expected.id.clone(),
            machine_id: expected.machine_id.clone(),
        })?;
        self.expected = Some(Arc::new(expected));
        Ok(())
    }

    pub fn same(&self, other: &Self) -> bool {
        self.grant.ptr_eq(&other.grant)
    }

    pub fn live(&self) -> bool {
        self.grant.strong_count() > 0
            && self
                .authorization
                .as_ref()
                .is_none_or(|host| host.available())
    }

    pub fn checked(&self) -> Result<&Client> {
        ensure!(self.live(), "{CHANGED}");
        Ok(&self.client)
    }

    pub fn native_folders(&self, machine: &navigation::Machine) -> bool {
        self.live()
            && self.server_id().is_none_or(|id| id == machine.id)
            && self.client.is_local_installation(machine)
    }

    pub fn allows_folder_picker(&self, catalog_loaded: bool) -> bool {
        if !self.live() || self.client.is_runner() {
            return false;
        }
        match self.client.verified_server_id() {
            Some(server) => self.server_id().is_none_or(|id| id == server),
            None => catalog_loaded,
        }
    }

    pub fn server_id(&self) -> Option<&str> {
        self.id
            .as_deref()
            .or_else(|| self.instance.get().map(|info| info.id.as_str()))
    }

    pub async fn verified(&self) -> Result<&Client> {
        if let Some(access) = &self.authorization {
            self.checked()?;
            let installation = access.verify_installation().await?;
            self.identify(Identity {
                id: access.server_id().to_owned(),
                machine_id: Some(installation),
            })?;
        } else if let Some(expected) = &self.expected {
            sync::verify_machine(self.checked()?.clone(), expected).await?;
        } else if self.client.verified_server_id().is_some() {
            let machine = self.checked()?.verified_machine().await?;
            self.identify(Identity {
                id: machine.id,
                machine_id: machine.machine_id,
            })?;
        } else if self.name.is_some() {
            let identity = self.checked()?.get::<Identity>("/v1/info").await?;
            self.identify(identity)?;
        }
        self.checked()
    }

    fn identify(&self, identity: Identity) -> Result<()> {
        self.checked()?;
        ensure!(
            valid_id(&identity.id)
                && self.id.as_ref().is_none_or(|id| *id == identity.id)
                && identity.machine_id.as_deref().is_none_or(valid_id)
                && self.instance.get_or_init(|| identity.clone()) == &identity,
            "{CHANGED}"
        );
        Ok(())
    }
}

fn verified_hosts(routes: &[Machine], existing: &[Host]) -> Vec<Host> {
    let mut hosts = Vec::new();
    for (id, name, client) in routes {
        if !unique(routes, id, client) {
            continue;
        }
        let name = name.trim();
        let label = if name.is_empty() {
            id.clone()
        } else if routes
            .iter()
            .any(|(other, title, _)| other != id && title.trim().eq_ignore_ascii_case(name))
        {
            format!("{name} ({id})")
        } else {
            name.to_owned()
        };
        let known = existing.iter().find(|host| {
            host.route.id.as_ref() == Some(id)
                && host.route.client.connection_id() == client.connection_id()
        });
        if let Some(host) = known.filter(|host| host.route.name.as_ref() == Some(&label)) {
            hosts.push(host.clone());
            continue;
        }
        let mut host = Host::new(client.clone(), Some(id.clone()), Some(label));
        if let Some(known) = known {
            host.route.instance = known.route.instance.clone();
            host.route.expected = known.route.expected.clone();
        }
        hosts.push(host);
    }
    hosts.sort_by(|a, b| a.route.id.cmp(&b.route.id));
    hosts
}

fn unique(routes: &[Machine], id: &str, client: &Client) -> bool {
    valid_id(id)
        && routes
            .iter()
            .filter(|(other, _, peer)| {
                id.eq_ignore_ascii_case(other)
                    || peer.connection_id() == client.connection_id()
                    || peer.base_url() == client.base_url()
            })
            .count()
            == 1
}

pub(crate) fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..")
        && !id.to_ascii_lowercase().starts_with("cloud:")
        && !id.contains(['|', '/', '\\'])
        && !id.contains(char::is_whitespace)
        && !id.contains(char::is_control)
}
