mod actions;
mod api;
mod bundle;
pub(super) use bundle::BundledApp;
pub(super) use view::checked_time;
mod harness;
mod routes;
mod runner;
mod sandboxes;
mod status;
mod view;

#[cfg(test)]
mod tests;

use super::*;
use routes::{AccessIssue, Host, Peer};
use sandboxes::Group;
use status::{Channel, Component, State};
use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
pub(super) struct UpdateRoutes {
    peers: Arc<Mutex<BTreeMap<String, Arc<routes::Grant>>>>,
    cloud: runner::Access,
    last_failures: Vec<String>,
}

impl SettingsPane {
    pub fn set_update_routes(&mut self, peers: Vec<(String, Client)>, cx: &mut Context<Self>) {
        if self.machine.is_none() || !self.update_routes.replace(peers) {
            return;
        }

        self.invalidate_updates(cx);
    }

    pub fn set_update_cloud(&mut self, cloud: Option<CloudSession>, cx: &mut Context<Self>) {
        self.update_routes.cloud.replace(cloud);
        self.invalidate_updates(cx);
    }

    fn invalidate_updates(&mut self, cx: &mut Context<Self>) {
        self.update_routes.last_failures.clear();
        self.updates = 0;
        if self.machine.is_some() && self.current_tab() == SettingsTab::Updates {
            self.confirmation = None;
            self.screen = None;
            self.poll = None;
            self.loading = None;
            if !self.saving {
                self.reload(cx);
            }
        }
        cx.notify();
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct HarnessVersion {
    #[serde(flatten)]
    pub version: Version,
    pub checked_at: Option<String>,
    pub install_origin: Option<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Version {
    #[serde(default)]
    pub update_available: bool,
    pub installed_version: Option<String>,
    pub latest_version: Option<String>,
    pub notes: Option<String>,
}

#[derive(Default, Clone, Copy, Debug, Eq, PartialEq)]
pub struct UpdateSummary {
    pub server: bool,
    pub harnesses: usize,
    pub installing: bool,
}

impl UpdateSummary {
    pub async fn fetch(
        client: &Client,
        alpha: bool,
    ) -> Result<(Self, Vec<desktop_core::sync::HarnessNotice>)> {
        anyhow::ensure!(!client.is_runner(), "Unsupported runner connection");
        if !routes::trusted(client) {
            let mut state = State::default();
            state.apply_harnesses(harness::list(client, false).await?);
            return Ok((Self::default(), state.harness_notices));
        }
        let state = api::summary(client, Channel::from(alpha)).await?;
        Ok((state.summary(), state.harness_notices))
    }

    pub fn available(self) -> usize {
        self.harnesses + usize::from(self.server)
    }

    pub fn label(self) -> Option<String> {
        label(self.available(), self.installing)
    }
}

fn label(count: usize, installing: bool) -> Option<String> {
    if installing {
        return Some("Updating…".into());
    }
    match count {
        0 => None,
        1 => Some("1 update available".into()),
        n => Some(format!("{n} updates available")),
    }
}

struct Machine {
    host: Host,
    state: State,
}

#[derive(Default)]
struct Updates {
    machines: Vec<Machine>,
    sandboxes: Vec<Group>,
    notices: Vec<String>,
}

pub(super) async fn load_with_routes(
    client: &Client,
    alpha: bool,
    force: bool,
    routes: &UpdateRoutes,
) -> Result<Box<dyn Screen>> {
    let mut scope = match routes.scope(client) {
        Ok(scope) => scope,
        Err(issue) => return Ok(Box::new(issue)),
    };

    let channel = Channel::from(alpha);
    let (runners, servers) = scope.peers.into_iter().partition(routes::Peer::is_runner);
    scope.peers = servers;
    let source = scope.source.clone();
    let (regular, hosted) = tokio::join!(
        load_servers(scope, channel, force),
        routes.cloud.load(&source, runners, channel)
    );
    let (running, warnings) = hosted?;
    let regular = regular?;
    if regular.is_none() && running.is_empty() && warnings.is_empty() {
        return Ok(Box::new(AccessIssue::Unverified));
    }
    let (mut machines, mut notices) =
        regular.unwrap_or_else(|| (vec![], vec!["Couldn’t verify the connected server.".into()]));
    machines.extend(running);
    notices.extend(warnings);
    notices.sort();
    if !force {
        notices.extend_from_slice(&routes.last_failures);
    }
    Ok(Box::new(Updates::group(machines, notices)))
}

async fn load_servers(
    scope: routes::Scope,
    channel: Channel,
    force: bool,
) -> Result<Option<(Vec<Machine>, Vec<String>)>> {
    if scope.source.is_runner() {
        return Ok(Some(Default::default()));
    }
    let directory = match scope.directory().await {
        Ok(directory) => directory,
        Err(error) => {
            let machine = api::unavailable(scope.source.clone(), routes::booting(&error)).await;
            return Ok(machine
                .state
                .server
                .is_some()
                .then_some((vec![machine], vec![])));
        }
    };

    let directory = Arc::new(directory);
    let mut work = tokio::task::JoinSet::new();
    for peer in scope.peers {
        let directory = directory.clone();
        work.spawn(async move {
            match directory.target(&peer).await {
                routes::Target::Ready(host) => Ok(Some(api::load(host, channel, force).await)),
                routes::Target::Unavailable { host, booting } => {
                    Ok(Some(api::unavailable_host(host, booting).await))
                }
                routes::Target::Skipped => Ok(peer.pending().map(|p| api::waiting(p, channel))),
                routes::Target::Notice(message) => Err(message),
            }
        });
    }
    let mut machines = Vec::new();
    let mut notices = Vec::new();
    while let Some(result) = work.join_next().await {
        match result? {
            Ok(Some(machine)) => machines.push(machine),
            Ok(None) => {}
            Err(message) => notices.push(message),
        }
    }
    Ok(Some((machines, notices)))
}

pub(super) fn install(id: &str, title: &str) -> Action {
    actions::from_harness(id, title)
}

impl Updates {
    fn group(mut machines: Vec<Machine>, notices: Vec<String>) -> Self {
        machines.sort_by_cached_key(|m| {
            (
                !m.host.current(),
                m.host.name.to_lowercase(),
                m.host.peer.id.clone(),
            )
        });
        let mut updates = Updates {
            notices,
            ..Self::default()
        };
        let mut sandboxes = BTreeMap::new();
        for machine in machines {
            if let Some(sandbox) = &machine.host.sandbox {
                let group = sandboxes
                    .entry(sandbox.key.clone())
                    .or_insert_with(|| Group::new(sandbox));
                group.machines.push(machine);
            } else {
                updates.machines.push(machine);
            }
        }
        updates.sandboxes = sandboxes.into_values().collect();
        updates
            .sandboxes
            .sort_by_cached_key(|g| g.title.to_lowercase());
        updates
    }

    fn all(&self) -> impl Iterator<Item = &Machine> {
        self.machines
            .iter()
            .chain(self.sandboxes.iter().flat_map(|g| &g.machines))
    }

    fn count(&self) -> usize {
        let components: usize = self
            .machines
            .iter()
            .map(|m| m.state.summary().available())
            .sum();
        components + self.sandboxes.iter().filter(|g| g.available()).count()
    }

    fn incomplete(&self) -> bool {
        !self.notices.is_empty() || self.all().any(|m| m.state.incomplete())
    }
}

impl Screen for Updates {
    fn in_progress(&self) -> bool {
        self.all().any(|m| m.state.in_progress())
    }

    fn update_count(&self) -> Option<usize> {
        Some(self.count())
    }

    fn body(&self, ui: &Ui) -> Div {
        self.view(ui)
    }
}
