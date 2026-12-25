use super::*;
use anyhow::{Context as _, ensure};
use sandboxes::{Catalog, Exclusion, Origin, Sandbox};
use std::collections::HashSet;
use std::sync::{OnceLock, Weak};

pub(super) struct Grant {
    client: Client,
    instance: OnceLock<String>,
    pending: Mutex<Option<status::Pending>>,
}

#[derive(Clone)]
pub(super) struct Peer {
    pub id: String,
    grant: Weak<Grant>,
}

#[derive(Clone)]
pub(super) struct Host {
    pub source: Peer,
    pub peer: Peer,
    pub name: String,
    pub sandbox: Option<Sandbox>,
}

pub(super) struct Scope {
    pub source: Peer,
    pub peers: Vec<Peer>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum AccessIssue {
    Direct,
    Disconnected,
    Unverified,
}

pub(super) struct Directory {
    source: Peer,
    members: BTreeMap<String, Member>,
    catalog: Catalog,
    info: Info,
}

pub(super) enum Target {
    Ready(Host),
    Unavailable { host: Host, booting: bool },
    Skipped,
    Notice(String),
}

impl Target {
    pub fn verified(self) -> Result<Host> {
        match self {
            Self::Ready(host) => Ok(host),
            _ => anyhow::bail!("Machine is unavailable"),
        }
    }
}

#[derive(Deserialize)]
struct Roster {
    machines: Vec<Member>,
}

#[derive(Deserialize)]
struct Member {
    #[serde(flatten)]
    machine: fleet::Machine,
    ephemeral: Option<Origin>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Info {
    pub id: String,
    pub name: String,
    machine_id: String,
    pub cloud_device_id: Option<String>,
}

pub(super) fn trusted(client: &Client) -> bool {
    !client.is_remote() || client.is_relayed()
}

pub(super) fn booting(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<desktop_core::ServerError>()
        .is_some_and(|e| e.status.as_u16() == 503)
}

pub(super) fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..")
        && id.trim() == id
        && !id.contains(char::is_control)
        && !id.contains(['|', '/', '\\'])
        && !id.to_ascii_lowercase().starts_with("cloud:")
}

fn duplicates<T: Eq + std::hash::Hash + Clone>(values: impl Iterator<Item = T>) -> HashSet<T> {
    let mut seen = HashSet::new();
    values.filter(|value| !seen.insert(value.clone())).collect()
}

impl UpdateRoutes {
    pub(crate) fn can_review_harness(&self, client: &Client) -> bool {
        !client.is_runner()
            && self
                .peers
                .lock()
                .unwrap()
                .values()
                .any(|grant| grant.client.connection_id() == client.connection_id())
    }

    pub(super) fn replace(&self, peers: Vec<(String, Client)>) -> bool {
        let ids = duplicates(peers.iter().map(|(id, _)| id.to_lowercase()));
        let connections = duplicates(peers.iter().map(|(_, client)| client.connection_id()));
        let origins = duplicates(peers.iter().map(|(_, client)| client.base_url().to_owned()));
        let mut grants = self.peers.lock().unwrap();
        let mut previous = std::mem::take(&mut *grants);
        let mut changed = false;
        for (id, client) in peers {
            if !valid_id(&id)
                || !trusted(&client)
                || client.runner_device().is_some_and(|device| device != id)
                || ids.contains(&id.to_lowercase())
                || connections.contains(&client.connection_id())
                || origins.contains(client.base_url())
            {
                continue;
            }
            let grant = previous
                .remove(&id)
                .filter(|old| old.client.connection_id() == client.connection_id())
                .unwrap_or_else(|| {
                    changed = true;
                    Arc::new(Grant {
                        client,
                        instance: OnceLock::new(),
                        pending: Mutex::default(),
                    })
                });
            grants.insert(id, grant);
        }
        changed || !previous.is_empty()
    }

    pub(super) fn scope(&self, client: &Client) -> Result<Scope, AccessIssue> {
        if !trusted(client) {
            return Err(AccessIssue::Direct);
        }
        let grants = self.peers.lock().unwrap();
        let mut source = None;
        let mut peers = Vec::new();
        for (id, grant) in grants.iter() {
            let peer = Peer {
                id: id.clone(),
                grant: Arc::downgrade(grant),
            };
            if grant.client.connection_id() == client.connection_id() {
                source = Some(peer.clone());
            }
            peers.push(peer);
        }
        Ok(Scope {
            source: source.ok_or(AccessIssue::Disconnected)?,
            peers,
        })
    }
}

impl Peer {
    pub fn is_runner(&self) -> bool {
        self.grant
            .upgrade()
            .is_some_and(|grant| grant.client.is_runner())
    }

    pub fn connected(&self) -> bool {
        self.grant.strong_count() != 0
    }

    pub fn client(&self) -> Result<Client> {
        Ok(self
            .grant
            .upgrade()
            .context("Machine disconnected")?
            .client
            .clone())
    }

    pub fn track(&self, pending: Option<status::Pending>) {
        if let Some(grant) = self.grant.upgrade() {
            *grant.pending.lock().unwrap() = pending;
        }
    }

    pub fn pending(&self) -> Option<status::Pending> {
        self.grant.upgrade()?.pending.lock().unwrap().clone()
    }

    pub fn identifies(&self, info: &Info) -> bool {
        self.id == info.id
            && valid_id(&info.machine_id)
            && self.grant.upgrade().is_some_and(|grant| {
                grant.instance.get_or_init(|| info.machine_id.clone()) == &info.machine_id
            })
    }

    pub async fn info(&self) -> Result<Info> {
        let client = self.client()?;
        ensure!(!client.is_runner(), "Expected a server");
        let info = client.get::<Info>("/v1/info").await?;
        ensure!(self.identifies(&info), "Machine changed");
        Ok(info)
    }
}

impl Scope {
    pub async fn directory(&self) -> Result<Directory> {
        let info = self.source.info().await?;
        let client = self.source.client()?;
        let roster = match client.get::<Roster>("/v1/machines").await {
            Ok(roster) => roster,
            Err(error)
                if error
                    .downcast_ref::<desktop_core::ServerError>()
                    .is_some_and(|e| matches!(e.status.as_u16(), 404 | 501)) =>
            {
                Roster::single(&info)
            }
            Err(error) => return Err(error),
        };
        let members = self.allowed(roster)?;
        let has_sandboxes = members.iter().any(|m| m.ephemeral.is_some());
        let inspect_current = client.is_relayed() && info.cloud_device_id.is_some();
        let catalog = if has_sandboxes || inspect_current {
            Catalog::load(&self.source).await
        } else {
            Catalog::default()
        };
        ensure!(self.source.connected(), "Machine disconnected");
        Ok(Directory {
            source: self.source.clone(),
            members: members
                .into_iter()
                .map(|member| (member.machine.id.clone(), member))
                .collect(),
            catalog,
            info,
        })
    }

    fn allowed(&self, roster: Roster) -> Result<Vec<Member>> {
        let ids = duplicates(roster.machines.iter().map(|m| m.machine.id.to_lowercase()));
        let names = duplicates(
            roster
                .machines
                .iter()
                .map(|m| m.machine.name.trim().to_lowercase()),
        );
        let mut current = roster.machines.iter().filter(|m| m.machine.is_current);
        let first = current.next().context("Missing current machine")?;
        ensure!(
            first.machine.id == self.source.id
                && first.machine.online
                && !ids.contains(&self.source.id.to_lowercase())
                && current.next().is_none(),
            "Machine changed"
        );

        Ok(roster
            .machines
            .into_iter()
            .filter(|m| {
                m.machine.online
                    && !ids.contains(&m.machine.id.to_lowercase())
                    && self
                        .peers
                        .iter()
                        .any(|p| p.id == m.machine.id && p.connected())
            })
            .map(|mut member| {
                let machine = &mut member.machine;
                let name = machine.name.trim();
                if name.is_empty() {
                    machine.name.clone_from(&machine.id);
                } else if names.contains(&name.to_lowercase()) {
                    machine.name = format!("{name} · {}", machine.id);
                }
                member
            })
            .collect())
    }
}

impl Roster {
    fn single(info: &Info) -> Self {
        Self {
            machines: vec![Member {
                machine: fleet::Machine {
                    id: info.id.clone(),
                    name: info.name.clone(),
                    online: true,
                    is_current: true,
                },
                ephemeral: None,
            }],
        }
    }
}

impl Directory {
    pub async fn target(&self, peer: &Peer) -> Target {
        let Some(member) = self.members.get(&peer.id) else {
            return Target::Skipped;
        };
        if !self.source.connected() || !peer.connected() {
            return Target::Skipped;
        }
        let info = if member.machine.is_current {
            Ok(self.info.clone())
        } else {
            peer.info().await
        };
        let name = &member.machine.name;
        let device = info
            .as_ref()
            .ok()
            .and_then(|i| i.cloud_device_id.as_deref());
        let sandbox = match self
            .catalog
            .resolve(&peer.id, device, member.ephemeral.as_ref())
        {
            Ok(sandbox) => sandbox,
            Err(Exclusion::Inactive) => return Target::Skipped,
            Err(Exclusion::Unavailable(reason)) => {
                return Target::Notice(format!("{name} · {reason}"));
            }
        };
        let host = Host {
            source: self.source.clone(),
            peer: peer.clone(),
            name: name.clone(),
            sandbox,
        };
        if info.is_err()
            || host.client().is_err()
            || host
                .sandbox
                .as_ref()
                .is_some_and(|s| !s.matches_device(device))
        {
            return Target::Unavailable {
                host,
                booting: info.as_ref().is_err_and(booting),
            };
        }
        Target::Ready(host)
    }
}

impl Host {
    pub fn current(&self) -> bool {
        self.peer.grant.ptr_eq(&self.source.grant)
    }

    pub fn client(&self) -> Result<Client> {
        ensure!(self.source.connected(), "Source disconnected");
        self.peer.client()
    }

    pub async fn recheck(&self) -> Result<Client> {
        ensure!(!self.client()?.is_runner(), "Expected a server");
        let scope = Scope {
            source: self.source.clone(),
            peers: vec![self.source.clone(), self.peer.clone()],
        };
        let directory = scope.directory().await?;
        let current = directory.target(&self.peer).await.verified()?;
        ensure!(
            current.sandbox == self.sandbox && current.name == self.name,
            "Machine changed"
        );
        self.client()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_unique_online_member_of_the_source_roster_can_use_an_approved_client() {
        let source = Client::new("http://localhost:0", None).unwrap();
        let relay = Client::remote("http://127.0.0.1:0", "fixture".into()).unwrap();
        let routes = UpdateRoutes::default();
        routes.replace(vec![
            ("source".into(), source.clone()),
            ("peer".into(), relay.clone()),
        ]);
        let scope = routes.scope(&source).unwrap();
        let current = json!({"id":"source","isCurrent":true,"online":true,"name":"A"});
        let peer = json!({"id":"peer","isCurrent":false,"online":true,"name":"B"});
        let other = json!({"id":"unknown","isCurrent":false,"online":true,"name":"B","url":"https://unapproved.invalid"});
        let roster =
            |machines: Vec<Value>| serde_json::from_value(json!({"machines":machines})).unwrap();
        let approved = |machines| {
            scope.allowed(roster(machines)).map(|members| {
                members
                    .into_iter()
                    .map(|m| m.machine.id)
                    .collect::<Vec<_>>()
            })
        };

        assert_eq!(
            approved(vec![current.clone(), peer.clone(), other]).unwrap(),
            ["source", "peer"]
        );
        assert!(approved(vec![peer.clone()]).is_err());
        let mut offline = peer.clone();
        offline["online"] = json!(false);
        assert_eq!(
            approved(vec![current.clone(), offline]).unwrap(),
            ["source"]
        );
        let mut duplicate = peer.clone();
        duplicate["id"] = json!("PEER");
        assert_eq!(
            approved(vec![current.clone(), peer.clone(), duplicate]).unwrap(),
            ["source"]
        );
        let mut competing = peer.clone();
        competing["isCurrent"] = json!(true);
        assert!(approved(vec![current.clone(), competing]).is_err());

        let mut same_name = peer.clone();
        same_name["name"] = json!("a");
        let labeled = scope.allowed(roster(vec![current, same_name])).unwrap();
        assert_eq!(labeled[0].machine.name, "A · source");
        assert_eq!(labeled[1].machine.name, "a · peer");

        let host = Host {
            name: "B".into(),
            sandbox: None,
            source: scope.source.clone(),
            peer: scope.peers.iter().find(|p| p.id == "peer").unwrap().clone(),
        };
        assert_eq!(
            host.client().unwrap().connection_id(),
            relay.connection_id()
        );
        routes.replace(vec![("peer".into(), relay)]);
        assert!(host.client().is_err());
    }
}
