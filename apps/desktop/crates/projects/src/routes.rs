use std::sync::{Arc, OnceLock, Weak};

use anyhow::{Result, ensure};
use desktop_core::{Client, ConnectionId};
use serde::Deserialize;

#[cfg(test)]
mod tests;

const CHANGED: &str = "The machine connection changed. Reopen the project picker.";

type Instance = OnceLock<Option<String>>;
type Machine = (String, String, Client);

#[derive(Deserialize)]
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
    grant: Weak<()>,
}

pub(crate) struct Routes {
    home: ConnectionId,
    pub current: Route,
    hosts: Vec<Host>,
}

#[derive(Clone)]
struct Host {
    route: Route,
    grant: Arc<()>,
}

impl Routes {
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
    fn new(client: Client, id: Option<String>, name: Option<String>) -> Self {
        let grant = Arc::new(());
        let route = Route {
            client,
            id,
            name,
            instance: Arc::new(Instance::new()),
            grant: Arc::downgrade(&grant),
        };
        Self { route, grant }
    }
}

impl Route {
    pub fn same(&self, other: &Self) -> bool {
        self.grant.ptr_eq(&other.grant)
    }

    pub fn live(&self) -> bool {
        self.grant.strong_count() > 0
    }

    pub fn checked(&self) -> Result<&Client> {
        ensure!(self.live(), "{CHANGED}");
        Ok(&self.client)
    }

    pub async fn verified(&self) -> Result<&Client> {
        if self.name.is_some() {
            let identity = self.checked()?.get::<Identity>("/v1/info").await?;
            self.identify(identity)?;
        }
        self.checked()
    }

    fn identify(&self, identity: Identity) -> Result<()> {
        self.checked()?;
        ensure!(
            self.id.as_ref() == Some(&identity.id)
                && identity.machine_id.as_deref().is_none_or(valid_id)
                && self.instance.get_or_init(|| identity.machine_id.clone())
                    == &identity.machine_id,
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

fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..")
        && !id.to_ascii_lowercase().starts_with("cloud:")
        && !id.contains(['|', '/', '\\'])
        && !id.contains(char::is_whitespace)
        && !id.contains(char::is_control)
}
