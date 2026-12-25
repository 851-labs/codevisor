use super::*;
use anyhow::{Context as _, ensure};
use desktop_core::ConnectionId;
use std::{
    collections::{HashMap, HashSet},
    fmt,
    sync::{Arc, OnceLock, Weak},
};

#[derive(Default)]
pub(crate) struct MachineRoutes {
    clients: HashMap<String, Arc<Route>>,
}

pub(super) struct Grants {
    pub source: Host,
    targets: HashMap<String, Weak<Route>>,
}

struct Route {
    id: String,
    client: Client,
    instance: OnceLock<String>,
}

impl Route {
    fn identifies(&self, info: &Identity) -> bool {
        info.id == self.id
            && machine_id(&info.machine_id)
            && self.instance.get_or_init(|| info.machine_id.clone()) == &info.machine_id
    }
}

#[derive(Clone)]
pub(super) struct Host {
    pub id: String,
    pub name: String,
    source: Weak<Route>,
    target: Weak<Route>,
}

#[derive(Default, Deserialize)]
pub(super) struct Roster {
    machines: Vec<Destination>,
}

#[derive(Deserialize)]
struct Destination {
    #[serde(flatten)]
    machine: fleet::Machine,
    ephemeral: Option<serde::de::IgnoredAny>,
}

#[derive(Clone)]
pub(super) struct Verified {
    pub client: Client,
    pub platform: Option<String>,
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Identity {
    id: String,
    name: String,
    machine_id: String,
    platform: Option<String>,
}

impl MachineRoutes {
    pub(super) fn retain_host(&self, host: &Host) -> Option<Host> {
        let retained = |old: &Weak<Route>| {
            let old = old.upgrade()?;
            let new = self.clients.get(&old.id)?;
            same(&old.client, &new.client).then(|| Arc::downgrade(new))
        };
        Some(Host {
            id: host.id.clone(),
            name: host.name.clone(),
            source: retained(&host.source)?,
            target: retained(&host.target)?,
        })
    }

    pub(super) fn has_peer(&self, client: &Client) -> bool {
        self.clients.len() > 1 && self.current(client).is_some()
    }

    pub(super) fn replace(&mut self, peers: Vec<(String, Client)>) -> bool {
        let duplicate_ids = duplicates(peers.iter().map(|(id, _)| id.to_lowercase()));
        let duplicate_connections = duplicates(peers.iter().map(|(_, c)| c.connection_id()));
        let duplicate_origins = duplicates(peers.iter().map(|(_, c)| c.base_url().to_owned()));
        let mut previous = std::mem::take(&mut self.clients);
        let mut changed = false;
        for (id, client) in peers {
            if !machine_id(&id)
                || duplicate_ids.contains(&id.to_lowercase())
                || duplicate_connections.contains(&client.connection_id())
                || duplicate_origins.contains(client.base_url())
                || (client.is_remote() && !client.is_relayed())
            {
                continue;
            }
            let grant = previous
                .remove(&id)
                .filter(|known| same(&known.client, &client))
                .unwrap_or_else(|| {
                    changed = true;
                    Arc::new(Route {
                        id: id.clone(),
                        client,
                        instance: OnceLock::new(),
                    })
                });
            self.clients.insert(id, grant);
        }
        changed || !previous.is_empty()
    }

    pub(super) fn grants(&self, client: &Client) -> Option<Grants> {
        let source = self.current(client)?;
        let targets = self
            .clients
            .iter()
            .map(|(id, route)| (id.clone(), Arc::downgrade(route)))
            .collect();
        Some(Grants { source, targets })
    }

    pub(super) fn current(&self, client: &Client) -> Option<Host> {
        let (id, route) = self.clients.iter().find(|(_, c)| same(&c.client, client))?;
        Some(Host {
            id: id.clone(),
            name: "Connected machine".into(),
            source: Arc::downgrade(route),
            target: Arc::downgrade(route),
        })
    }

    pub(super) fn destination(&self, client: &Client, machine: &fleet::Machine) -> Option<Host> {
        let target = self.clients.get(&machine.id)?;
        self.current(client)?.on(machine, Arc::downgrade(target))
    }
}

impl Grants {
    pub fn destination(&self, roster: &Roster, machine: &fleet::Machine) -> Option<Host> {
        let target = self.targets.get(&machine.id)?;
        let host = self.source.on(machine, target.clone())?;
        roster.allows(&host).then_some(host)
    }
}

fn duplicates<T: Eq + std::hash::Hash + Clone>(values: impl Iterator<Item = T>) -> HashSet<T> {
    let mut seen = HashSet::new();
    values.filter(|value| !seen.insert(value.clone())).collect()
}

pub(super) fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..") && id.trim() == id && !id.contains(char::is_control)
}

fn machine_id(id: &str) -> bool {
    valid_id(id) && !id.to_ascii_lowercase().starts_with("cloud:") && !id.contains(['|', '/', '\\'])
}

fn same(left: &Client, right: &Client) -> bool {
    left.connection_id() == right.connection_id()
}

impl Roster {
    pub fn machines(&self) -> impl Iterator<Item = &fleet::Machine> {
        self.machines
            .iter()
            .filter(|item| item.ephemeral.is_none())
            .map(|item| &item.machine)
    }

    pub(super) fn hosts(&self, routes: &MachineRoutes, client: &Client) -> Vec<Host> {
        let Some(grants) = routes.grants(client) else {
            return Vec::new();
        };
        let mut hosts = self
            .machines()
            .filter_map(|machine| grants.destination(self, machine))
            .collect::<Vec<_>>();
        hosts.sort_by_cached_key(|host| (!host.current(), host.name.to_lowercase()));
        hosts
    }

    fn contains(&self, id: &str, current: bool) -> bool {
        let mut matches = self.machines.iter().filter(|item| {
            item.machine.id.eq_ignore_ascii_case(id) || (current && item.machine.is_current)
        });
        let Some(item) = matches.next() else {
            return false;
        };
        matches.next().is_none()
            && item.machine.id == id
            && item.machine.online
            && item.machine.is_current == current
            && item.ephemeral.is_none()
    }

    fn allows(&self, host: &Host) -> bool {
        if self.machines.is_empty() {
            return host.local();
        }
        host.source
            .upgrade()
            .is_some_and(|route| self.contains(&route.id, true))
            && (host.current() || self.contains(&host.id, false))
    }
}

impl PartialEq for Host {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
            && self.source.ptr_eq(&other.source)
            && self.target.ptr_eq(&other.target)
    }
}
impl Eq for Host {}
impl fmt::Debug for Host {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Host")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

impl Host {
    fn on(&self, machine: &fleet::Machine, target: Weak<Route>) -> Option<Self> {
        if !machine.online || machine.is_current != self.source.ptr_eq(&target) {
            return None;
        }
        let host = Self {
            id: machine.id.clone(),
            name: machine.name.clone(),
            source: self.source.clone(),
            target,
        };
        host.connected().then_some(host)
    }

    pub fn current(&self) -> bool {
        self.source.ptr_eq(&self.target)
    }

    pub(super) fn local(&self) -> bool {
        self.current() && self.client().is_ok_and(|client| !client.is_remote())
    }

    pub fn connected(&self) -> bool {
        self.source.strong_count() > 0 && self.target.strong_count() > 0
    }

    fn client(&self) -> Result<Client> {
        ensure!(self.connected(), "Machine disconnected");
        Ok(self
            .target
            .upgrade()
            .context("Machine disconnected")?
            .client
            .clone())
    }

    fn source(&self) -> Result<Client> {
        ensure!(self.connected(), "Machine disconnected");
        Ok(self
            .source
            .upgrade()
            .context("Machine disconnected")?
            .client
            .clone())
    }

    pub fn belongs_to(&self, source: ConnectionId) -> bool {
        self.source
            .upgrade()
            .is_some_and(|c| c.client.connection_id() == source)
    }

    pub(super) fn targets(&self, connection: ConnectionId) -> bool {
        self.target
            .upgrade()
            .is_some_and(|r| r.client.connection_id() == connection)
    }

    pub async fn roster(&self) -> Result<Roster> {
        self.source()?.get("/v1/machines").await
    }

    pub async fn verify(&self, roster: &Roster) -> Result<(Client, String)> {
        let verified = self.inspect(roster).await?;
        Ok((verified.client, verified.name))
    }

    pub async fn inspect(&self, roster: &Roster) -> Result<Verified> {
        ensure!(roster.allows(self), "Machine unavailable");
        let client = self.client()?;
        let info = identify(&self.target, &client).await?;
        ensure!(self.connected(), "Machine disconnected");
        Ok(Verified {
            client,
            name: info.name,
            platform: info.platform,
        })
    }

    pub async fn recheck(&self) -> Result<(Roster, Verified)> {
        let roster = self.roster().await?;
        ensure!(
            !roster.machines.is_empty() && roster.allows(self),
            "Machine unavailable"
        );
        if !self.current() {
            identify(&self.source, &self.source()?).await?;
        }
        let verified = self.inspect(&roster).await?;
        Ok((roster, verified))
    }
}

async fn identify(route: &Weak<Route>, client: &Client) -> Result<Identity> {
    let info = client.get("/v1/info").await?;
    ensure!(
        route.upgrade().is_some_and(|route| route.identifies(&info)),
        "Machine changed"
    );
    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local() -> Client {
        Client::new("http://127.0.0.1:4001", None).unwrap()
    }

    fn relay() -> Client {
        Client::remote("http://127.0.0.1:4002", "fixture".into()).unwrap()
    }

    fn machine(id: &str, current: bool) -> Value {
        json!({"id":id,"name":id,"online":true,"isCurrent":current})
    }

    fn roster(machines: Vec<Value>) -> Roster {
        serde_json::from_value(json!({"machines":machines})).unwrap()
    }

    #[test]
    fn only_connected_verified_machines_are_selectable() {
        let source = local();
        let target = relay();
        let other = Client::new("https://elsewhere.example.test", None).unwrap();
        let mut routes = MachineRoutes::default();
        let local = machine("local", true);
        let peer = machine("peer", false);
        let members = roster(vec![local.clone(), peer.clone(), machine("direct", false)]);
        routes.replace(vec![
            ("local".into(), source.clone()),
            ("peer".into(), target.clone()),
            ("direct".into(), other.clone()),
        ]);
        assert!(routes.current(&other).is_none());
        assert!(members.hosts(&routes, &other).is_empty());
        let hosts = members.hosts(&routes, &source);
        assert_eq!(hosts.len(), 2);
        assert!(hosts[0].current());
        assert!(!hosts[1].current());
        assert!(same(&hosts[1].client().unwrap(), &target));
        assert!(hosts[1].belongs_to(source.connection_id()));
        assert!(!hosts[1].belongs_to(target.connection_id()));
        let empty = Roster::default();
        assert!(empty.allows(&hosts[0]));
        assert!(!empty.allows(&hosts[1]));
        assert!(!empty.allows(&routes.current(&target).unwrap()));

        let mut offline = peer.clone();
        offline["online"] = json!(false);
        let mut sandbox = peer.clone();
        sandbox["ephemeral"] = json!({"provider":"fixture"});
        for item in [offline, sandbox, machine("unknown", false)] {
            let members = roster(vec![local.clone(), item]);
            assert_eq!(members.hosts(&routes, &source), [hosts[0].clone()]);
            assert!(!members.allows(&hosts[1]));
        }
        let mut ephemeral = local.clone();
        ephemeral["ephemeral"] = json!({"provider":"fixture"});
        for rows in [
            vec![peer.clone()],
            vec![ephemeral, peer.clone()],
            vec![machine("unknown", true), peer.clone()],
            vec![local.clone(), machine("other", true), peer.clone()],
            vec![local.clone(), machine("LOCAL", false), peer.clone()],
        ] {
            let members = roster(rows);
            assert!(members.hosts(&routes, &source).is_empty());
            assert!(!members.allows(&hosts[1]));
        }
        assert!(!roster(vec![local, peer, machine("PEER", false)]).allows(&hosts[1]));
    }

    #[test]
    fn grants_survive_refresh_but_never_follow_a_replacement_connection() {
        let source = local();
        let target = relay();
        let mut routes = MachineRoutes::default();
        let peers = vec![
            ("local".into(), source.clone()),
            ("peer".into(), target.clone()),
        ];
        routes.replace(peers.clone());
        let fleet = roster(vec![machine("local", true), machine("peer", false)]);
        let host = fleet.hosts(&routes, &source).pop().unwrap();
        let grants = routes.grants(&source).unwrap();
        let peer = fleet.machines().find(|m| !m.is_current).unwrap();
        let destination = grants.destination(&fleet, peer).unwrap();
        assert!(same(&destination.client().unwrap(), &target));
        assert!(!routes.replace(peers.clone()));
        assert!(host.connected());
        assert!(routes.replace(vec![
            ("local".into(), source.clone()),
            ("peer".into(), relay()),
        ]));
        assert!(!host.connected());
        assert!(!destination.connected());
        assert!(host.client().is_err());
        assert!(grants.destination(&fleet, peer).is_none());
        routes.replace(peers);
        assert!(!host.connected());
        assert!(grants.destination(&fleet, peer).is_none());
        let fresh = fleet.hosts(&routes, &source).pop().unwrap();
        let grants = routes.grants(&source).unwrap();
        routes.replace(vec![("peer".into(), target)]);
        assert!(!fresh.connected());
        assert!(fresh.client().is_err());
        assert!(grants.destination(&fleet, peer).is_none());
    }

    #[test]
    fn rejects_ambiguous_or_synthetic_routes() {
        let mut routes = MachineRoutes::default();
        let client = local();
        for id in [
            "",
            ".",
            "..",
            " local",
            "cloud:placeholder",
            "CLOUD:placeholder",
            "one/two",
            "id|extra",
            "host\n",
        ] {
            routes.replace(vec![(id.into(), client.clone())]);
            assert!(routes.current(&client).is_none());
        }
        routes.replace(vec![
            ("One".into(), client.clone()),
            ("one".into(), relay()),
        ]);
        assert!(routes.clients.is_empty());
        routes.replace(vec![("one".into(), client.clone()), ("two".into(), client)]);
        assert!(routes.clients.is_empty());
        routes.replace(vec![("one".into(), local()), ("two".into(), local())]);
        assert!(routes.clients.is_empty());
    }

    #[test]
    fn a_route_is_bound_to_both_server_and_instance() {
        let route = Route {
            id: "peer".into(),
            client: relay(),
            instance: OnceLock::new(),
        };
        let info = |id: &str, instance: &str| Identity {
            id: id.into(),
            name: "Machine".into(),
            machine_id: instance.into(),
            platform: None,
        };
        assert!(!route.identifies(&info("other", "other-instance")));
        assert!(!route.identifies(&info("peer", "")));
        assert!(route.identifies(&info("peer", "one")));
        assert!(!route.identifies(&info("peer", "two")));
        assert!(route.identifies(&info("peer", "one")));
    }
}
