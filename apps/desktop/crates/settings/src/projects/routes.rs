use super::*;
use anyhow::{Context as _, ensure};
use serde::de::DeserializeOwned;
use std::collections::HashMap;
use std::sync::{
    OnceLock,
    atomic::{AtomicBool, Ordering},
};
use std::time::Duration;

mod local;

#[derive(Clone, Default)]
pub(crate) struct ProjectRoutes {
    local: Option<Client>,
    snapshot: Arc<Snapshot>,
    source: Arc<OnceLock<Identity>>,
}

#[derive(Default)]
struct Snapshot {
    peers: Vec<Peer>,
    revoked: AtomicBool,
}

struct Peer {
    id: String,
    client: Client,
    identity: Arc<OnceLock<Identity>>,
}

#[derive(Clone)]
pub(super) struct Machine {
    source: Arc<Server>,
    target: Arc<Server>,
    snapshot: Weak<Snapshot>,
    label: Option<Arc<str>>,
}

struct Server {
    client: Client,
    info: Info,
}

#[derive(Deserialize)]
struct Info {
    #[serde(flatten)]
    identity: Identity,
    name: String,
    icon: Option<String>,
}

#[derive(Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Identity {
    id: String,
    machine_id: String,
}

#[derive(Deserialize)]
struct Roster {
    machines: Vec<Member>,
}

#[derive(Deserialize)]
struct Member {
    #[serde(flatten)]
    machine: fleet::Machine,
    ephemeral: Option<serde::de::IgnoredAny>,
}

impl SettingsPane {
    pub fn set_project_routes(&mut self, peers: Vec<(String, Client)>, cx: &mut Context<Self>) {
        if self.machine.is_none()
            || !self.project_routes.replace(peers)
            || self.current_tab() != SettingsTab::Projects
        {
            return;
        }
        self.loading = None;
        self.reset_page();
        if !self.saving {
            self.reload(cx);
        }
        cx.notify();
    }
}

impl ProjectRoutes {
    pub(crate) fn connections(&self) -> Vec<(String, desktop_core::ConnectionId)> {
        self.snapshot
            .peers
            .iter()
            .map(|peer| (peer.id.clone(), peer.client.connection_id()))
            .collect()
    }

    pub(super) fn watches(&self, client: &Client, connection: desktop_core::ConnectionId) -> bool {
        let includes = |id| {
            self.snapshot
                .peers
                .iter()
                .any(|peer| peer.client.connection_id() == id)
        };
        self.check().is_ok()
            && (client.connection_id() == connection
                || includes(connection) && includes(client.connection_id()))
    }

    fn replace(&mut self, mut peers: Vec<(String, Client)>) -> bool {
        peers.sort_by(|a, b| a.0.cmp(&b.0));
        let old = &self.snapshot.peers;
        if old.len() == peers.len()
            && old
                .iter()
                .zip(&peers)
                .all(|(known, (id, client))| known.matches(id, client))
        {
            return false;
        }
        let peers = peers
            .into_iter()
            .map(|(id, client)| {
                let identity = old
                    .iter()
                    .find(|peer| peer.matches(&id, &client))
                    .map(|peer| peer.identity.clone())
                    .unwrap_or_default();
                Peer {
                    id,
                    client,
                    identity,
                }
            })
            .collect();
        self.snapshot.revoked.store(true, Ordering::Release);
        self.snapshot = Arc::new(Snapshot {
            peers,
            ..Snapshot::default()
        });
        true
    }

    pub(super) fn check(&self) -> Result<()> {
        self.snapshot.check()
    }

    pub(super) async fn machines(&self, client: &Client) -> Result<(Vec<Machine>, Vec<String>)> {
        self.check()?;
        let expected = self.snapshot.source_id(client)?;
        let source = Arc::new(Server::connect(client, expected, &self.source).await?);
        self.check()?;
        let current = Machine {
            source: source.clone(),
            target: source.clone(),
            snapshot: Arc::downgrade(&self.snapshot),
            label: None,
        };
        let mut machines = vec![current.clone()];
        let mut warnings = Vec::new();
        let peers = self.snapshot.destinations(&source);
        if peers.is_empty() {
            return Ok((machines, warnings));
        }

        let Ok(roster) = current.read::<Roster>("/v1/machines").await else {
            warnings.push("Couldn’t check which other machines are online.".into());
            return Ok((machines, warnings));
        };
        let jobs = peers
            .into_iter()
            .filter(|peer| roster.allows(current.id(), &peer.id))
            .map(|peer| {
                let current = current.clone();
                let (id, client, pin) =
                    (peer.id.clone(), peer.client.clone(), peer.identity.clone());
                async move { current.peer(client, &id, &pin).await }
            });
        for peer in parallel(jobs.collect()).await? {
            match peer {
                Ok(machine) => machines.push(machine),
                Err(_) => warnings.push("Couldn’t verify a connected machine.".into()),
            }
        }
        Machine::disambiguate(&mut machines, &mut warnings);
        machines.sort_by_cached_key(|machine| (!machine.current(), machine.name().to_lowercase()));
        Ok((machines, warnings))
    }
}

impl Peer {
    fn matches(&self, id: &str, client: &Client) -> bool {
        self.id == id && self.client.connection_id() == client.connection_id()
    }
}

impl Snapshot {
    fn check(&self) -> Result<()> {
        ensure!(
            !self.revoked.load(Ordering::Acquire),
            "Machine connections changed"
        );
        Ok(())
    }

    fn unique(&self, peer: &Peer) -> bool {
        valid_id(&peer.id)
            && self
                .peers
                .iter()
                .filter(|other| {
                    other.id.eq_ignore_ascii_case(&peer.id)
                        || other.client.connection_id() == peer.client.connection_id()
                        || other.client.base_url() == peer.client.base_url()
                })
                .count()
                == 1
    }

    fn source_id(&self, source: &Client) -> Result<Option<&str>> {
        ensure!(
            !source.is_remote() || source.is_relayed(),
            "Unverified connection"
        );
        let current = self
            .peers
            .iter()
            .find(|peer| peer.client.connection_id() == source.connection_id());
        if let Some(peer) = current {
            ensure!(self.unique(peer), "Ambiguous connected machine");
            return Ok(Some(&peer.id));
        }
        ensure!(
            !source.is_remote(),
            "Machine connection is no longer approved"
        );
        Ok(None)
    }

    fn destinations(&self, source: &Server) -> Vec<&Peer> {
        let approved = self.source_id(&source.client).ok().flatten();
        if approved != Some(source.info.identity.id.as_str()) {
            return Vec::new();
        }
        self.peers
            .iter()
            .filter(|peer| {
                peer.client.is_relayed()
                    && peer.client.base_url() != source.client.base_url()
                    && !peer.id.eq_ignore_ascii_case(&source.info.identity.id)
                    && self.unique(peer)
            })
            .collect()
    }
}

impl Roster {
    fn allows(&self, source: &str, target: &str) -> bool {
        let ready = |id: &str, current: bool| {
            let mut matches = self
                .machines
                .iter()
                .filter(|entry| entry.machine.id.eq_ignore_ascii_case(id));
            let Some(entry) = matches.next() else {
                return false;
            };
            matches.next().is_none()
                && entry.machine.id == id
                && entry.machine.is_current == current
                && entry.machine.online
                && entry.ephemeral.is_none()
        };
        self.machines
            .iter()
            .filter(|entry| entry.machine.is_current)
            .count()
            == 1
            && ready(source, true)
            && ready(target, false)
    }
}

pub(super) fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..")
        && id.trim() == id
        && !id.contains(['|', '/', '\\'])
        && !id.contains(char::is_control)
        && !id.to_ascii_lowercase().starts_with("cloud:")
}

impl Identity {
    fn bind(&self, expected: Option<&str>, pin: &OnceLock<Self>) -> Result<()> {
        ensure!(
            valid_id(&self.id) && valid_id(&self.machine_id),
            "Invalid machine identity"
        );
        ensure!(expected.is_none_or(|id| self.id == id), "Unexpected server");
        ensure!(
            pin.get_or_init(|| self.clone()) == self,
            "Server instance changed"
        );
        Ok(())
    }
}

async fn read<T: DeserializeOwned>(client: &Client, path: &str) -> Result<T> {
    tokio::time::timeout(Duration::from_secs(15), client.get(path)).await?
}

impl Server {
    async fn connect(
        client: &Client,
        expected: Option<&str>,
        pin: &OnceLock<Identity>,
    ) -> Result<Self> {
        let info: Info = read(client, "/v1/info").await?;
        info.identity.bind(expected, pin)?;
        Ok(Self {
            client: client.clone(),
            info,
        })
    }

    async fn verify(&self) -> Result<()> {
        let info: Info = read(&self.client, "/v1/info").await?;
        ensure!(info.identity == self.info.identity, "Machine changed");
        Ok(())
    }
}

impl Machine {
    #[cfg(test)]
    pub(super) fn fixture(routes: &ProjectRoutes, id: &str) -> Self {
        let server = |id: &str, client| {
            Arc::new(Server {
                client,
                info: Info {
                    identity: Identity {
                        id: id.into(),
                        machine_id: format!("{id}-instance"),
                    },
                    name: id.into(),
                    icon: None,
                },
            })
        };
        let source = server("local", Client::new("http://127.0.0.1:4001", None).unwrap());
        let target = if id == "local" {
            source.clone()
        } else {
            server(
                id,
                Client::remote("http://127.0.0.1:4002", "fixture".into()).unwrap(),
            )
        };
        Self {
            source,
            target,
            snapshot: Arc::downgrade(&routes.snapshot),
            label: None,
        }
    }

    async fn peer(&self, client: Client, id: &str, pin: &OnceLock<Identity>) -> Result<Self> {
        self.check()?;
        let target = Server::connect(&client, Some(id), pin).await?;
        self.check()?;
        ensure!(
            target.info.identity.machine_id != self.source.info.identity.machine_id,
            "Duplicate machine"
        );
        Ok(Self {
            target: Arc::new(target),
            ..self.clone()
        })
    }

    pub(super) fn current(&self) -> bool {
        Arc::ptr_eq(&self.source, &self.target)
    }

    pub(super) fn connection(&self) -> desktop_core::ConnectionId {
        self.target.client.connection_id()
    }

    fn disambiguate(machines: &mut Vec<Self>, warnings: &mut Vec<String>) {
        let mut instances = HashMap::new();
        let mut names = HashMap::new();
        for machine in machines.iter() {
            let instance = machine.target.info.identity.machine_id.to_lowercase();
            *instances.entry(instance).or_insert(0usize) += 1;
            *names.entry(machine.name().to_lowercase()).or_insert(0usize) += 1;
        }
        machines.retain_mut(|machine| {
            let instance = machine.target.info.identity.machine_id.to_lowercase();
            if !machine.current() && instances[&instance] > 1 {
                warnings.push(format!(
                    "Couldn’t verify a unique connection to {}.",
                    machine.name()
                ));
                return false;
            }
            if names[&machine.name().to_lowercase()] > 1 {
                machine.label = Some(format!("{} ({})", machine.name(), machine.id()).into());
            }
            true
        });
    }

    pub(super) fn same_route(&self, other: &Self) -> bool {
        self.snapshot.ptr_eq(&other.snapshot)
            && self.target.client.connection_id() == other.target.client.connection_id()
            && self.target.info.identity == other.target.info.identity
    }

    pub(super) fn id(&self) -> &str {
        &self.target.info.identity.id
    }

    pub(super) fn name(&self) -> &str {
        if let Some(label) = &self.label {
            return label;
        }
        let name = self.target.info.name.trim();
        if name.is_empty() || name.contains(char::is_control) {
            self.id()
        } else {
            name
        }
    }

    pub(super) fn symbol(&self) -> Option<&str> {
        self.target.info.icon.as_deref()
    }

    pub(super) fn check(&self) -> Result<()> {
        self.snapshot
            .upgrade()
            .context("Machine disconnected")?
            .check()
    }

    pub(super) async fn read<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        self.check()?;
        let value = read(&self.target.client, path).await?;
        self.check()?;
        Ok(value)
    }

    pub(super) async fn verify(&self) -> Result<()> {
        self.check()?;
        if !self.current() {
            let (_, roster) = tokio::try_join!(
                self.source.verify(),
                read::<Roster>(&self.source.client, "/v1/machines")
            )?;
            ensure!(
                roster.allows(&self.source.info.identity.id, self.id()),
                "Machine offline"
            );
            self.check()?;
        }
        self.target.verify().await?;
        self.check()
    }

    pub(super) async fn send<T: DeserializeOwned>(&self, call: Call) -> Result<T> {
        self.verify().await?;
        let value = call.send(&self.target.client).await?;
        self.check()?;
        Ok(value)
    }
}

#[cfg(test)]
#[path = "route_tests.rs"]
mod tests;
