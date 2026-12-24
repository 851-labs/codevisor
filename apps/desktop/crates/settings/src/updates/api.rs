use super::*;
use anyhow::ensure;
use status::{Drain, Pause, Pending, Phase, Run, Step, Subject};

pub(super) const RUN: &str = "/v1/updates/run";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Health {
    ok: bool,
    database: String,
    app_owned: Option<bool>,
    service_managed: Option<bool>,
    migration: Option<Migration>,
}

#[derive(Deserialize)]
struct Migration {
    name: String,
    completed: f32,
    total: f32,
    error: Option<String>,
}

impl Health {
    pub fn standalone(&self) -> bool {
        self.ok
            && self.database == "ready"
            && self.app_owned == Some(false)
            && self.service_managed != Some(true)
    }

    pub fn migration(&self) -> Option<Phase> {
        let migration = self.migration.as_ref();
        match self.database.as_str() {
            "migrating" => {
                let name = migration
                    .map(|m| m.name.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or("Updating server data…");
                let progress = migration
                    .filter(|m| m.total > 0.)
                    .map(|m| m.completed / m.total);
                Some(Phase::working(name, progress))
            }
            "failed" => Some(Phase::failed(
                migration.and_then(|m| m.error.as_deref()),
                "The server couldn’t finish updating its data.",
            )),
            _ => None,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Server {
    current_version: String,
    current_build_number: Option<u64>,
    latest_version: String,
    latest_build_number: Option<u64>,
    update_available: bool,
    checked_at: Option<String>,
    channel: Channel,
    migration_state: Option<String>,
    last_apply: Option<Apply>,
}

#[derive(Deserialize)]
struct Apply {
    state: String,
    message: Option<String>,
    progress: Option<f32>,
    at: String,
}

impl Server {
    pub fn phase(&self, pending: Option<&Pending>) -> Phase {
        match self.migration_state.as_deref() {
            Some("running") => return Phase::working("Updating server data…", None),
            Some("failed") => return Phase::Failed("Couldn’t update server data.".into()),
            _ => {}
        }
        if let Some(pending) = pending {
            let reached = match (pending.build, self.current_build_number) {
                (Some(target), Some(installed)) => installed >= target,
                (Some(_), None) => {
                    pending.version == self.current_version && !self.update_available
                }
                (None, _) => pending.version == self.current_version,
            };
            if reached {
                return Phase::Idle;
            }
        }
        if let Some(report) = &self.last_apply
            && pending.and_then(|p| p.previous_report.as_ref()) != Some(&report.at)
        {
            let message = report.message.as_deref().filter(|s| !s.is_empty());
            match report.state.as_str() {
                "failed" if self.update_available || pending.is_some() => {
                    return Phase::failed(message, "The update failed on the machine.");
                }
                "draining" => return Phase::working(message.unwrap_or("Pausing chats…"), None),
                "installing" => {
                    return Phase::working(message.unwrap_or("Installing…"), report.progress);
                }
                _ => {}
            }
        }
        pending.map_or(Phase::Idle, reconnecting)
    }

    pub fn apply(self, state: &mut State, pending: Option<&Pending>) {
        let phase = self.phase(pending);
        state.checked_at = self.checked_at;
        state.last_apply = self.last_apply.map(|report| report.at);
        let version = Version {
            installed_version: Some(
                self.channel
                    .version(self.current_version, self.current_build_number),
            ),
            latest_version: Some(
                self.channel
                    .version(self.latest_version, self.latest_build_number),
            ),
            update_available: self.channel != Channel::Development && self.update_available,
            notes: None,
        };
        state.server = Some(server_row(self.channel, version, phase));
    }
}

fn reconnecting(pending: &Pending) -> Phase {
    if pending.expired() {
        Phase::Failed(
            "Couldn’t verify the new server version. Check the machine before trying again.".into(),
        )
    } else {
        Phase::working("Waiting for the server to restart…", None)
    }
}

fn server_row(channel: Channel, version: Version, phase: Phase) -> Component {
    Component {
        title: "Codevisor Server".into(),
        subject: Subject::Server(channel),
        version,
        phase,
    }
}

pub(super) async fn pause(client: &Client, run: &Run) -> Option<Pause> {
    if run.state != Step::Pausing {
        return None;
    }
    let drain = client.get::<Drain>("/v1/restart/drain").await.ok()?;
    run.pause(&drain)
}

pub(super) async fn summary(client: &Client, channel: Channel) -> Result<State> {
    let state = read(client, channel, None, false).await;
    ensure!(
        state.server.is_some()
            || state.run.is_some()
            || !state.harnesses.is_empty()
            || !state.harness_notices.is_empty(),
        "Updates unavailable"
    );
    Ok(state)
}

pub(super) async fn unavailable(peer: Peer, booting: bool) -> Machine {
    let host = Host {
        name: "Connected machine".into(),
        source: peer.clone(),
        peer,
        sandbox: None,
    };
    unavailable_host(host, booting).await
}

pub(super) fn waiting(pending: Pending, channel: Channel) -> Machine {
    let state = State {
        server: Some(server_row(
            channel,
            Version::default(),
            reconnecting(&pending),
        )),
        ..State::default()
    };
    Machine {
        host: pending.host,
        state,
    }
}

pub(super) async fn unavailable_host(host: Host, booting: bool) -> Machine {
    let mut state = State::default();
    let health = if booting
        && let Ok(client) = host.client()
        && !client.is_runner()
    {
        client.get::<Health>("/v1/health").await.ok()
    } else {
        None
    };
    let phase = health
        .and_then(|h| h.migration())
        .or_else(|| host.peer.pending().as_ref().map(reconnecting));
    if let Some(phase) = phase {
        state.server = Some(server_row(Channel::Stable, Version::default(), phase));
    } else {
        state
            .notices
            .push("Couldn’t verify this machine. Check its connection and try again.".into());
    }
    Machine { host, state }
}

pub(super) async fn load(host: Host, channel: Channel, force: bool) -> Machine {
    let Ok(client) = host.client() else {
        return unavailable_host(host, false).await;
    };
    let state = read(&client, channel, Some(&host), force).await;
    Machine { host, state }
}

pub(super) async fn read(
    client: &Client,
    channel: Channel,
    host: Option<&Host>,
    force: bool,
) -> State {
    if client.is_runner() {
        return State::default();
    }
    let sandbox = host.is_some_and(|h| h.sandbox.is_some());
    let pending = host.and_then(|h| h.peer.pending());
    let (health, run, harnesses) = tokio::join!(
        client.get::<Health>("/v1/health"),
        client.get::<Run>(RUN),
        harness::list(client, sandbox),
    );
    let mut state = State {
        run: run.ok(),
        ..State::default()
    };
    if let Some(host) = host
        && host.client().is_err()
    {
        return State {
            notices: vec!["This machine disconnected.".into()],
            ..State::default()
        };
    }
    if state.run.is_none() {
        state
            .notices
            .push("Couldn’t check for updates in progress.".into());
    }
    let force = force && state.can_install() && pending.as_ref().is_none_or(Pending::expired);
    let (server, harnesses, pause) = tokio::join!(
        server_info(client, health.as_ref().ok(), channel, force),
        harness::check(host, harnesses, state.run.as_ref(), force),
        async {
            if let Some(run) = &state.run
                && host.is_some()
                && !sandbox
            {
                pause(client, run).await
            } else {
                None
            }
        },
    );
    state.pause = pause;
    match server {
        Ok(Some(server)) => server.apply(&mut state, pending.as_ref()),
        Ok(None) if !sandbox => {}
        _ => {
            let phase = health
                .ok()
                .and_then(|h| h.migration())
                .or_else(|| pending.as_ref().map(reconnecting));
            if let Some(phase) = phase {
                state.server = Some(server_row(channel, Version::default(), phase));
            } else {
                state
                    .notices
                    .push("Couldn’t check the server version.".into());
            }
        }
    }
    if pending.is_some()
        && let Some(host) = host
        && state
            .server
            .as_ref()
            .is_some_and(|server| !server.phase.active())
    {
        host.peer.track(None);
    }

    match harnesses {
        Ok(rows) => state.apply_harnesses(rows),
        Err(_) => state
            .notices
            .push("Couldn’t check harness versions.".into()),
    }
    state
}

async fn server_info(
    client: &Client,
    health: Option<&Health>,
    channel: Channel,
    force: bool,
) -> Result<Option<Server>> {
    if health.is_some_and(|h| h.app_owned == Some(true) || h.service_managed == Some(true)) {
        return Ok(None);
    }
    ensure!(
        health.is_some_and(Health::standalone),
        "Unknown server ownership"
    );
    let path = format!(
        "/v1/update?channel={}&refresh={}",
        channel.name(),
        u8::from(force)
    );
    client.get(&path).await.map(Some)
}
