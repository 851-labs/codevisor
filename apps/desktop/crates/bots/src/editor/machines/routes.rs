use super::{BotEditorOptions, Destination, Fleet};
use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, ConnectionId};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use tokio::sync::watch;

type Connections = HashMap<String, Registration>;

struct Registration {
    connection: ConnectionId,
    origin: String,
    instance: Instance,
}

pub(crate) struct EditorHost {
    options: BotEditorOptions,
    connections: watch::Sender<Connections>,
}

impl Default for EditorHost {
    fn default() -> Self {
        Self {
            options: BotEditorOptions::default(),
            connections: watch::channel(HashMap::new()).0,
        }
    }
}

impl EditorHost {
    pub(crate) fn set(&mut self, options: BotEditorOptions) {
        self.connections.send_modify(|connections| {
            connections.retain(|id, known| {
                options
                    .clients
                    .get(id)
                    .is_some_and(|client| client.connection_id() == known.connection)
            });
            for (id, client) in &options.clients {
                connections
                    .entry(id.clone())
                    .or_insert_with(|| Registration {
                        connection: client.connection_id(),
                        origin: client.base_url().to_owned(),
                        instance: Instance::default(),
                    });
            }
        });
        self.options = options;
    }

    pub(in crate::editor) fn snapshot(&self, client: &Client) -> (BotEditorOptions, LiveRoutes) {
        let connections = self.connections.borrow();
        let home = connections
            .iter()
            .find(|(_, entry)| entry.connection == client.connection_id())
            .map(|(id, entry)| (id.clone(), entry.instance.clone()));
        let registrations = connections
            .values()
            .map(|entry| (entry.connection, entry.instance.clone()))
            .collect();
        (
            self.options.clone(),
            LiveRoutes {
                home,
                registrations: Arc::new(registrations),
                current: self.connections.subscribe(),
            },
        )
    }
}

#[derive(Clone)]
pub(in crate::editor) struct LiveRoutes {
    home: Option<(String, Instance)>,
    registrations: Arc<HashMap<ConnectionId, Instance>>,
    current: watch::Receiver<Connections>,
}

impl LiveRoutes {
    fn instance(&self, id: &str, client: &Client) -> Result<Instance> {
        let connections = self.current.borrow();
        let active = connections.get(id).context(CHANGED)?;
        ensure!(active.connection == client.connection_id(), "{CHANGED}");
        if let Some(initial) = self.registrations.get(&active.connection) {
            ensure!(initial.same_registration(&active.instance), "{CHANGED}");
        }
        Ok(active.instance.clone())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::editor) struct Identity {
    id: String,
    name: String,
    icon: Option<String>,
    machine_id: Option<String>,
}

#[derive(Clone, Default)]
struct Instance(Arc<OnceLock<String>>);

impl Instance {
    fn check(&self, id: Option<String>) -> Result<()> {
        let id = id.filter(|id| valid_id(id)).context(CHANGED)?;
        ensure!(self.0.get_or_init(|| id.clone()) == &id, "{CHANGED}");
        Ok(())
    }

    fn same_registration(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    fn duplicates(&self, other: &Self) -> bool {
        self.0
            .get()
            .zip(other.0.get())
            .is_some_and(|(a, b)| a.eq_ignore_ascii_case(b))
    }
}

#[derive(Clone)]
struct Endpoint {
    id: String,
    name: String,
    icon: Option<String>,
    label: Option<String>,
    client: Client,
    instance: Instance,
}

#[derive(Clone)]
pub(crate) struct Route {
    home: Endpoint,
    peer: Option<Endpoint>,
    live: LiveRoutes,
}

const CHANGED: &str = "The machine connection changed. Reopen the bot editor and try again.";

mod sandbox;

impl Route {
    pub(in crate::editor) fn home(
        client: Client,
        machine: Identity,
        live: LiveRoutes,
    ) -> Result<Self> {
        let instance = if let Some((expected, instance)) = &live.home {
            check_identity(expected, &machine.id)?;
            instance.clone()
        } else {
            Instance::default()
        };
        instance.check(machine.machine_id)?;
        let route = Self {
            home: Endpoint {
                id: machine.id,
                name: machine.name,
                icon: machine.icon,
                label: None,
                client,
                instance,
            },
            live,
            peer: None,
        };
        route.check()?;
        Ok(route)
    }

    pub(in crate::editor) fn peer(&self, to: &Destination, client: Client) -> Result<Self> {
        self.check_destination(to)?;
        let mut route = self.clone();
        route.peer = Some(Endpoint {
            id: to.id.clone(),
            name: to.name.clone(),
            icon: to.icon.clone(),
            label: to.label.clone(),
            instance: self.live.instance(&to.id, &client)?,
            client,
        });
        route.check()?;
        Ok(route)
    }

    fn check_destination(&self, to: &Destination) -> Result<()> {
        self.check()?;
        ensure!(
            self.peer.is_none()
                && self.live.home.is_some()
                && to.online
                && !to.is_current
                && to.ephemeral.is_none()
                && valid_id(&to.id)
                && !to.id.eq_ignore_ascii_case(&self.home.id),
            "This machine is unavailable."
        );
        Ok(())
    }

    pub(super) fn check_unconnected(&self, to: &Destination) -> Result<()> {
        self.check_destination(to)?;
        ensure!(
            !self
                .live
                .current
                .borrow()
                .keys()
                .any(|id| id.eq_ignore_ascii_case(&to.id)),
            "{CHANGED}"
        );
        Ok(())
    }

    fn target(&self) -> &Endpoint {
        self.peer.as_ref().unwrap_or(&self.home)
    }

    pub(in crate::editor) fn icon(&self) -> Option<&str> {
        self.target().icon.as_deref()
    }

    pub(crate) fn id(&self) -> &str {
        &self.target().id
    }

    pub(crate) fn name(&self) -> &str {
        let target = self.target();
        target.label.as_deref().unwrap_or(&target.name)
    }

    pub(crate) fn client(&self) -> &Client {
        &self.target().client
    }

    pub(crate) fn installation(&self) -> Result<&str> {
        self.target()
            .instance
            .0
            .get()
            .map(String::as_str)
            .context(CHANGED)
    }

    pub(crate) fn check(&self) -> Result<()> {
        ensure!(self.live.current.has_changed().is_ok(), "{CHANGED}");
        let connections = self.live.current.borrow();
        self.home.check(&connections, self.live.home.is_some())?;
        if let Some(peer) = &self.peer {
            ensure!(!peer.instance.duplicates(&self.home.instance), "{CHANGED}");
            peer.check(&connections, true)?;
        }
        Ok(())
    }

    pub(crate) fn check_transfer_to(&self, target: &Self) -> Result<()> {
        self.check()?;
        target.check()?;
        ensure!(
            self.peer.is_some()
                && target.peer.is_none()
                && self.home.id == target.home.id
                && self.home.instance.same_registration(&target.home.instance)
                && self.home.client.connection_id() == target.home.client.connection_id(),
            "{CHANGED}"
        );
        Ok(())
    }

    pub(crate) async fn verify_target(&self) -> Result<()> {
        self.check()?;
        self.target().verify().await?;
        self.check()
    }

    pub(crate) async fn verified(&self) -> Result<&Client> {
        if let Some(peer) = &self.peer {
            let (fleet, ()) = tokio::try_join!(self.fleet(), self.verify_target())?;
            fleet.check(&peer.id, &peer.name, false)?;
        } else {
            self.verify_target().await?;
        }
        self.check()?;
        Ok(self.client())
    }

    pub(super) async fn verify_fork(
        &self,
        to: &Destination,
        peer: Option<&Client>,
    ) -> Result<Option<Route>> {
        let connected = peer
            .map(|client| self.peer(to, client.clone()))
            .transpose()?;
        if let Some(route) = &connected {
            route.verify_target().await?;
        }
        self.fleet().await?.check(&to.id, &to.name, true)?;
        if let Some(route) = &connected {
            route.check()?;
        } else {
            self.check_unconnected(to)?;
        }
        Ok(connected)
    }

    pub(super) async fn fleet(&self) -> Result<Fleet> {
        self.check()?;
        let (fleet, ()) = tokio::try_join!(
            self.home.client.get::<Fleet>("/v1/machines"),
            self.home.verify(),
        )?;
        self.check()?;
        fleet.check_home(&self.home.id)?;
        Ok(fleet)
    }
}

impl Endpoint {
    fn check(&self, connections: &Connections, registered: bool) -> Result<()> {
        ensure!(valid_id(&self.id), "{CHANGED}");
        let connection = self.client.connection_id();
        if registered {
            let current = connections.get(&self.id).context(CHANGED)?;
            ensure!(
                current.connection == connection
                    && self.instance.same_registration(&current.instance),
                "{CHANGED}"
            );
        }
        ensure!(
            connections.iter().all(|(id, route)| {
                registered && id == &self.id
                    || !id.eq_ignore_ascii_case(&self.id)
                        && route.connection != connection
                        && route.origin != self.client.base_url()
            }),
            "{CHANGED}"
        );
        Ok(())
    }

    async fn verify(&self) -> Result<()> {
        let machine = self.client.get::<Identity>("/v1/info").await?;
        check_identity(&self.id, &machine.id)?;
        self.instance.check(machine.machine_id)
    }
}

pub(super) fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..")
        && id.trim() == id
        && !id.contains(char::is_control)
        && !id.contains(['|', '/', '\\'])
        && !id.to_ascii_lowercase().starts_with("cloud:")
        && !id.starts_with("sandbox:")
}

pub(super) fn check_identity(expected: &str, actual: &str) -> Result<()> {
    ensure!(valid_id(expected) && expected == actual, "{CHANGED}");
    Ok(())
}

impl Fleet {
    pub(super) fn check_home(&self, id: &str) -> Result<()> {
        let mut current = self.machines.iter().filter(|m| m.is_current);
        let machine = current.next().context(CHANGED)?;
        check_identity(id, &machine.id)?;
        ensure!(
            machine.online && machine.ephemeral.is_none() && current.next().is_none(),
            "{CHANGED}"
        );
        ensure!(
            self.machines
                .iter()
                .filter(|m| m.id.eq_ignore_ascii_case(id))
                .count()
                == 1,
            "{CHANGED}"
        );
        Ok(())
    }
}
