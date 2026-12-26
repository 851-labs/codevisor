mod actions;
mod view;

#[cfg(test)]
mod tests;

use super::*;
use crate::routes::{Grants, Host, Roster, Verified, valid_id};
use anyhow::{Context as _, ensure};
use desktop_core::browser_use::{Configuration, Destination};
use std::{sync::Arc, time::Duration};
use tokio::{task::JoinSet, time::timeout};

const PROBE_TIMEOUT: Duration = Duration::from_secs(15);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Tool {
    Browser,
    Computer,
}

struct Builtin {
    server: Server,
    machines: Vec<Machine>,
    automations: Option<usize>,
}

struct Machine {
    name: String,
    state: State,
}

enum State {
    Offline,
    Direct {
        mac_permissions: bool,
    },
    Unapproved,
    Failed,
    Ready {
        target: Target,
        availability: Availability,
        setup: Setup,
    },
}

#[derive(Clone)]
struct Target {
    host: Host,
    plugin: Plugin,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Plugin {
    id: String,
    name: String,
    tool: Tool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MachineState {
    machine_id: String,
    server: Server,
    enabled: bool,
    disabled_here: bool,
}

struct Availability {
    switch: Switch,
    status: String,
    mark: Mark,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mark {
    Ready,
    Connecting,
    Attention,
    Quiet,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Switch {
    On,
    Off,
    Suppressed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Setup {
    None,
    Browser {
        installer: Option<Destination>,
        managed: Option<bool>,
    },
    BrowserFailed,
    LocalMac,
    RemoteMac,
}

pub(super) async fn load(
    client: &Client,
    server: Server,
    tool: Tool,
    grants: Option<Grants>,
) -> Result<Box<dyn Screen>> {
    let plugin = Plugin::new(&server, tool)?;
    let grants = grants.filter(|grants| grants.source.belongs_to(client.connection_id()));
    let (machines, subscriptions) = tokio::join!(
        machines(client, grants, plugin),
        lists::subscriptions(client, &server.id)
    );
    Ok(Box::new(Builtin {
        server,
        machines: machines.unwrap_or_else(|_| vec![Machine::current(State::Failed)]),
        automations: subscriptions.ok().map(|items| items.len()),
    }))
}

impl Tool {
    pub(super) fn from_server(server: &Server) -> Option<Self> {
        match server.kind.as_str() {
            "browserUse" => Some(Self::Browser),
            "computerUse" => Some(Self::Computer),
            _ => None,
        }
    }
}

impl Plugin {
    fn new(server: &Server, tool: Tool) -> Result<Self> {
        ensure!(
            valid_id(&server.id) && !server.name.trim().is_empty(),
            "Invalid plugin"
        );
        Ok(Self {
            id: server.id.clone(),
            name: server.name.clone(),
            tool,
        })
    }

    fn on_peer(&self, servers: &[Server]) -> Result<Self> {
        let mut matches = servers.iter().filter(|s| s.name == self.name);
        let server = matches.next().context("Plugin unavailable")?;
        ensure!(
            matches.next().is_none()
                && Tool::from_server(server) == Some(self.tool)
                && servers.iter().filter(|s| s.id == server.id).count() == 1,
            "Plugin changed"
        );
        Self::new(server, self.tool)
    }

    fn matches(&self, server: &Server) -> bool {
        server.id == self.id
            && server.name == self.name
            && Tool::from_server(server) == Some(self.tool)
    }

    fn path(&self) -> String {
        server_path(&self.id)
    }

    fn state_path(&self) -> String {
        format!("{}/machine-state", self.path())
    }
}

async fn probe<T>(request: impl Future<Output = Result<T>>) -> Result<T> {
    timeout(PROBE_TIMEOUT, request).await?
}

async fn machines(client: &Client, grants: Option<Grants>, plugin: Plugin) -> Result<Vec<Machine>> {
    let Some(grants) = grants else {
        if client.is_remote() && !client.is_relayed() {
            let machine = probe(client.verified_machine()).await?;
            return Ok(vec![Machine::direct(
                plugin.tool,
                &machine.name,
                &machine.platform,
            )]);
        }
        return Ok(vec![Machine::current(State::Unapproved)]);
    };
    let (roster, source) = probe(grants.source.recheck()).await?;
    let roster = Arc::new(roster);
    let mut rows = Vec::new();
    let mut work = JoinSet::new();
    for machine in roster.machines() {
        let index = rows.len();
        let mut row = Machine {
            name: machine_label(&roster, machine),
            state: if machine.online {
                State::Unapproved
            } else {
                State::Offline
            },
        };
        if let Some(mut host) = grants.destination(&roster, machine) {
            host.name.clone_from(&row.name);
            let plugin = plugin.clone();
            let roster = roster.clone();
            let source = source.clone();
            row.state = State::Failed;
            work.spawn(async move { (index, Target::load(host, plugin, &roster, source).await) });
        }
        rows.push(row);
    }
    while let Some(result) = work.join_next().await {
        if let (index, Ok(state)) = result? {
            rows[index].state = state;
        }
    }
    Ok(rows)
}

fn machine_label(roster: &Roster, machine: &fleet::Machine) -> String {
    let name = machine.name.trim();
    if name.is_empty() || name.contains(char::is_control) {
        return machine.id.clone();
    }
    let same_name = roster
        .machines()
        .filter(|m| m.name.trim().eq_ignore_ascii_case(name));
    if same_name.count() > 1 {
        return format!("{name} · {}", machine.id);
    }
    name.to_owned()
}

fn installer_name(destination: Destination) -> &'static str {
    if destination == Destination::WebStore {
        "Chrome Web Store"
    } else {
        "Chrome extension installer"
    }
}

impl Machine {
    fn direct(tool: Tool, name: &str, platform: &str) -> Self {
        let mut machine = Self::current(State::Direct {
            mac_permissions: tool == Tool::Computer && platform == "darwin",
        });
        let name = name.trim();
        if !name.is_empty() && !name.contains(char::is_control) {
            machine.name = name.into();
        }
        machine
    }

    fn current(state: State) -> Self {
        Self {
            name: "Connected machine".into(),
            state,
        }
    }
}

impl Target {
    async fn load(
        host: Host,
        mut plugin: Plugin,
        roster: &Roster,
        source: Verified,
    ) -> Result<State> {
        let verified = if host.current() {
            source
        } else {
            let peer = probe(host.inspect(roster)).await?;
            let servers: Vec<Server> = probe(peer.client.get("/v1/mcps")).await?;
            plugin = plugin.on_peer(&servers)?;
            peer
        };
        ensure!(host.connected(), "Machine disconnected");
        let target = Self { host, plugin };
        let (availability, setup) = tokio::join!(
            target.availability(&verified.client),
            Setup::load(target.plugin.tool, &verified)
        );
        ensure!(target.host.connected(), "Machine disconnected");
        Ok(State::Ready {
            target,
            availability: availability?,
            setup: setup.unwrap_or(Setup::BrowserFailed),
        })
    }

    async fn availability(&self, client: &Client) -> Result<Availability> {
        let state: MachineState = probe(client.get(&self.plugin.state_path())).await?;
        state.check(&self.host.id, &self.plugin)
    }

    fn still_named(&self, roster: &Roster) -> bool {
        roster
            .machines()
            .find(|machine| machine.id == self.host.id)
            .is_some_and(|machine| machine_label(roster, machine) == self.host.name)
    }
}

impl MachineState {
    fn check(self, machine: &str, plugin: &Plugin) -> Result<Availability> {
        ensure!(
            self.machine_id == machine
                && plugin.matches(&self.server)
                && self.enabled == (self.server.enabled && !self.disabled_here),
            "Unexpected plugin state"
        );
        let switch = if self.disabled_here {
            Switch::Suppressed
        } else if self.enabled {
            Switch::On
        } else {
            Switch::Off
        };
        let (mark, status) = match self.server.connection_state.as_str() {
            _ if !self.enabled => (Mark::Quiet, "Off".into()),
            "connected" => (Mark::Ready, self.server.summary()),
            "connecting" => (Mark::Connecting, "Connecting…".into()),
            "disconnected" => (Mark::Ready, "Ready".into()),
            "needsAuthorization" | "expired" => (Mark::Attention, "Authorization required".into()),
            "needsSetup" | "unavailable" => (Mark::Attention, "Setup required".into()),
            _ => (Mark::Attention, "Needs attention".into()),
        };
        Ok(Availability {
            switch,
            status,
            mark,
        })
    }
}

impl Setup {
    async fn load(tool: Tool, verified: &Verified) -> Result<Self> {
        match tool {
            Tool::Browser => {
                let config = probe(Configuration::load(&verified.client)).await?;
                Ok(Self::browser(&config))
            }
            Tool::Computer => Ok(Self::computer(
                verified.platform.as_deref(),
                &verified.client,
                cfg!(target_os = "macos"),
            )),
        }
    }

    fn browser(config: &Configuration) -> Self {
        Self::Browser {
            installer: config.installer(),
            managed: config.managed_available,
        }
    }

    fn installer(self) -> Option<Destination> {
        match self {
            Self::Browser { installer, .. } => installer,
            _ => None,
        }
    }

    fn managed_status(self) -> Option<&'static str> {
        match self {
            Self::Browser {
                managed: Some(true),
                ..
            } => Some("Managed browser available"),
            Self::Browser {
                managed: Some(false),
                ..
            } => Some("Managed browser unavailable"),
            _ => None,
        }
    }

    fn computer(platform: Option<&str>, client: &Client, mac: bool) -> Self {
        use desktop_ui::permissions::ComputerUseHost;
        match ComputerUseHost::resolve(platform, client.is_remote(), mac) {
            ComputerUseHost::LocalMac => Self::LocalMac,
            ComputerUseHost::RemoteMac => Self::RemoteMac,
            ComputerUseHost::Other => Self::None,
        }
    }
}
