mod api;
mod directory;
#[cfg(test)]
mod tests;

use super::*;
use api::{Info, Progress};
use directory::Directory;
use status::{Phase, Subject};
use std::time::{Duration, Instant};

const STALE: &str = "The runner or Cloud account changed. Check again before updating.";
const UNAVAILABLE: &str = "Couldn’t verify the Cloud runner. Check its connection in Machines.";

#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
struct Target {
    sandbox: String,
    device: String,
}

impl Target {
    fn bound(peer: &Peer) -> Option<Self> {
        let client = peer.client().ok()?;
        let device = client.runner_device()?;
        let sandbox = client.runner_sandbox_id()?;
        (client.is_relayed() && peer.id == device && routes::valid_id(sandbox)).then(|| Self {
            sandbox: sandbox.to_owned(),
            device: device.to_owned(),
        })
    }

    fn client(&self, host: &Host) -> Result<Client, &'static str> {
        if Self::bound(&host.peer).as_ref() != Some(self) {
            return Err(STALE);
        }
        host.client().map_err(|_| STALE)
    }

    async fn version(&self, host: &Host) -> Result<String, &'static str> {
        self.client(host)?
            .identify(Some(&self.device))
            .await
            .map(|m| m.version)
            .map_err(|_| UNAVAILABLE)
    }
}

#[derive(Clone)]
struct Attempt {
    host: Host,
    version: String,
    channel: Channel,
    previous: Option<String>,
    started: Instant,
}

impl Attempt {
    fn waiting(&self) -> Phase {
        if self.started.elapsed() >= Duration::from_secs(12 * 60) {
            Phase::Failed("Couldn’t verify the updated runner. Reconnect and check again.".into())
        } else {
            Phase::working("Waiting for the runner to reconnect…", None)
        }
    }
}

struct Session {
    cloud: CloudSession,
    pending: BTreeMap<Target, Attempt>,
}

#[derive(Clone, Default)]
pub(super) struct Access(Arc<Mutex<Option<Session>>>);

#[derive(Clone)]
pub(super) struct Route {
    access: Access,
    target: Target,
}

impl Access {
    pub fn replace(&mut self, cloud: Option<CloudSession>) {
        self.0.lock().unwrap().take();
        self.0 = Arc::new(Mutex::new(cloud.map(|cloud| Session {
            cloud,
            pending: BTreeMap::new(),
        })));
    }

    pub fn same(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    fn session(&self) -> Option<CloudSession> {
        self.0.lock().unwrap().as_ref().map(|s| s.cloud.clone())
    }

    fn pending(&self) -> BTreeMap<Target, Attempt> {
        self.0
            .lock()
            .unwrap()
            .as_ref()
            .map(|s| s.pending.clone())
            .unwrap_or_default()
    }

    fn finish(&self, target: &Target, attempt: &Attempt) {
        if let Some(session) = self.0.lock().unwrap().as_mut()
            && session
                .pending
                .get(target)
                .is_some_and(|p| p.started == attempt.started)
        {
            session.pending.remove(target);
        }
    }

    pub async fn load(
        &self,
        source: &Peer,
        peers: Vec<Peer>,
        channel: Channel,
    ) -> Result<(Vec<Machine>, Vec<String>)> {
        let mut pending = self.pending();
        if peers.is_empty() && pending.is_empty() {
            return Ok(Default::default());
        }
        let Some(cloud) = self.session() else {
            return Ok((
                vec![],
                vec!["Sign in to Codevisor Cloud to check runner updates.".into()],
            ));
        };
        let directory = if peers.is_empty() {
            None
        } else {
            Directory::load(&cloud).await.ok()
        };
        let mut work = tokio::task::JoinSet::new();
        let mut notices = vec![];
        let mut machines = vec![];
        for peer in peers {
            let Some(target) = Target::bound(&peer) else {
                notices.push(UNAVAILABLE.into());
                continue;
            };
            let Some((name, sandbox)) = directory.as_ref().and_then(|d| d.resolve(&target)) else {
                if !pending.contains_key(&target) {
                    notices.push(format!("{} · {UNAVAILABLE}", peer.id));
                }
                continue;
            };
            let host = Host {
                source: source.clone(),
                peer,
                name,
                sandbox: Some(sandbox),
            };
            let attempt = pending.remove(&target);
            let route = Route {
                access: self.clone(),
                target,
            };
            work.spawn(async move { route.load(host, channel, attempt).await });
        }
        for (target, attempt) in pending {
            let route = Route {
                access: self.clone(),
                target,
            };
            work.spawn(async move { route.follow(attempt, None).await });
        }
        while let Some(machine) = work.join_next().await {
            machines.push(machine?);
        }
        anyhow::ensure!(self.session().is_some() && source.connected(), STALE);
        Ok((machines, notices))
    }
}

impl Route {
    async fn follow(&self, attempt: Attempt, host: Option<Host>) -> Machine {
        let channel = attempt.channel;
        let (info, live) = tokio::join!(self.info(channel), async {
            let host = host.as_ref()?;
            let version = self.target.version(host).await.ok()?;
            self.target.client(host).ok()?;
            Some(version)
        });
        let state = match (info, live) {
            (Ok(info), Some(version)) => info.state(self.clone(), &version, Some(&attempt)),
            (info, _) => {
                let phase = match &info {
                    Ok(info) => info
                        .report(Some(&attempt))
                        .unwrap_or_else(|| attempt.waiting()),
                    Err(_) => attempt.waiting(),
                };
                State {
                    server: Some(component(channel, Version::default(), phase)),
                    notices: info.err().into_iter().map(str::to_owned).collect(),
                    ..State::default()
                }
            }
        };
        if !state.in_progress() {
            self.access.finish(&self.target, &attempt);
        }
        Machine {
            host: host.unwrap_or(attempt.host),
            state,
        }
    }

    async fn read(&self, host: &Host, channel: Channel) -> Result<(Info, String), &'static str> {
        let live = self.target.version(host).await?;
        self.target.client(host)?;
        let info = self.info(channel).await?;
        self.target.client(host)?;
        Ok((info, live))
    }

    async fn load(self, host: Host, channel: Channel, pending: Option<Attempt>) -> Machine {
        if let Some(attempt) = pending {
            return self.follow(attempt, Some(host)).await;
        }
        let state = match self.read(&host, channel).await {
            Ok((info, live)) => info.state(self, &live, None),
            Err(reason) => State {
                notices: vec![reason.into()],
                ..State::default()
            },
        };
        Machine { host, state }
    }

    pub async fn start(
        &self,
        host: &Host,
        selected: &Component,
        channel: Channel,
    ) -> Result<(), &'static str> {
        self.target.client(host)?;
        let cloud = self.access.session().ok_or(STALE)?;
        let directory = Directory::load(&cloud).await.map_err(|_| UNAVAILABLE)?;
        let (name, sandbox) = directory.resolve(&self.target).ok_or(STALE)?;
        if name != host.name || host.sandbox.as_ref() != Some(&sandbox) {
            return Err(STALE);
        }
        let (info, live) = self.read(host, channel).await?;
        let current = info.state(self.clone(), &live, None);
        if !current.can_install()
            || !current
                .server
                .as_ref()
                .is_some_and(|item| item.matches_review(selected))
            || self.access.pending().contains_key(&self.target)
        {
            return Err(STALE);
        }
        let Some(version) = self.apply(host, channel).await? else {
            return Ok(());
        };
        let mut access = self.access.0.lock().unwrap();
        let session = access.as_mut().ok_or(STALE)?;
        session.pending.insert(
            self.target.clone(),
            Attempt {
                host: host.clone(),
                version,
                channel,
                previous: current.last_apply,
                started: Instant::now(),
            },
        );
        Ok(())
    }
}

fn component(channel: Channel, version: Version, phase: Phase) -> Component {
    Component {
        title: format!("Cloud runner ({})", channel.name()),
        subject: Subject::Server(channel),
        version,
        phase,
    }
}

impl Info {
    fn state(self, route: Route, live: &str, pending: Option<&Attempt>) -> State {
        let phase = self.phase(live, pending);
        let verified = live == self.current_version;
        let version = Version {
            installed_version: Some(live.to_owned()),
            latest_version: Some(self.latest_version),
            update_available: self.update_available && verified,
            notes: None,
        };
        State {
            server: Some(component(self.channel, version, phase)),
            runner: verified.then_some(route),
            checked_at: Some(self.checked_at),
            last_apply: self.last_apply.map(|r| r.at),
            ..State::default()
        }
    }

    fn report(&self, pending: Option<&Attempt>) -> Option<Phase> {
        let report = self.last_apply.as_ref()?;
        if report.state == Progress::Draining {
            return Some(Phase::working("Pausing chats…", None));
        }
        if pending.and_then(|p| p.previous.as_ref()) != Some(&report.at)
            && (pending.is_some() || self.update_available)
        {
            return Some(Phase::failed(
                report.message.as_deref(),
                "The Cloud runner update failed.",
            ));
        }
        None
    }

    fn phase(&self, live: &str, pending: Option<&Attempt>) -> Phase {
        if let Some(phase) = self.report(pending) {
            return phase;
        }
        if let Some(attempt) = pending
            && (live != attempt.version || self.current_version != attempt.version)
        {
            return attempt.waiting();
        }
        if self.current_version != live {
            return Phase::Failed(
                "The runner version doesn’t match Cloud. Reconnect and check again.".into(),
            );
        }
        Phase::Idle
    }
}
