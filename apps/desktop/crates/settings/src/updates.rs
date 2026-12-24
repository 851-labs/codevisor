mod actions;
mod api;
mod harness;
mod routes;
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
    last_failures: Vec<String>,
}

impl SettingsPane {
    pub fn set_update_routes(&mut self, peers: Vec<(String, Client)>, cx: &mut Context<Self>) {
        if self.machine.is_none() || !self.update_routes.replace(peers) {
            return;
        }

        self.update_routes.last_failures.clear();
        self.updates = 0;
        if self.current_tab() == SettingsTab::Updates {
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
    pub async fn fetch(client: &Client, alpha: bool) -> Result<Self> {
        anyhow::ensure!(routes::trusted(client), "Unverified update connection");
        let state = api::summary(client, Channel::from(alpha)).await?;
        Ok(state.summary())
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
    let scope = match routes.scope(client) {
        Ok(scope) => scope,
        Err(issue) => return Ok(Box::new(issue)),
    };

    let channel = Channel::from(alpha);
    let directory = match scope.directory().await {
        Ok(directory) => directory,
        Err(error) => {
            let machine = api::unavailable(scope.source, routes::booting(&error)).await;
            if machine.state.server.is_none() {
                return Ok(Box::new(AccessIssue::Unverified));
            }
            return Ok(Box::new(Updates::group(vec![machine], vec![])));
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
    notices.sort();
    if !force {
        notices.extend_from_slice(&routes.last_failures);
    }
    Ok(Box::new(Updates::group(machines, notices)))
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
