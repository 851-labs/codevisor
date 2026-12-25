use super::*;
use crate::routes::MachineRoutes;
use desktop_core::ConnectionId;
use desktop_ui::ActionButton;
use std::{collections::BTreeSet, sync::Weak, time::Duration};
use tokio::sync::mpsc;

#[cfg(test)]
mod tests;

const INTERVAL: Duration = Duration::from_secs(300);

#[derive(Default)]
struct Links {
    login: Weak<()>,
    routes: MachineRoutes,
    active: Vec<Link>,
    interrupted: BTreeSet<String>,
}

impl gpui::Global for Links {}

struct Link {
    pair: Pair,
    state: State,
    signal: mpsc::Sender<()>,
    _worker: Task<()>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Ready,
    Working,
    Failed,
}

impl Links {
    fn replace(&mut self, session: &CloudSession, peers: Vec<(String, Client)>) {
        let login = session.login_key();
        if !self.login.ptr_eq(&login) {
            *self = Self {
                login,
                ..Self::default()
            };
        }
        self.routes.replace(peers);
        self.active.retain(|link| {
            if link.pair.0.iter().all(Host::connected) {
                return true;
            }
            self.interrupted
                .extend(link.pair.0.iter().map(|host| host.id.clone()));
            false
        });
    }

    fn interrupted(&self, client: &Client) -> bool {
        self.routes
            .current(client)
            .is_some_and(|host| self.interrupted.contains(&host.id))
    }

    fn reviewed(&mut self, pair: &Pair) {
        for host in &pair.0 {
            self.interrupted.remove(&host.id);
        }
    }

    fn for_client(&self, connection: ConnectionId) -> Option<&Link> {
        self.active
            .iter()
            .find(|l| l.pair.0.iter().any(|h| h.targets(connection)))
    }

    fn free(&self, host: &Host) -> bool {
        self.routes.retain_host(host).is_some()
            && !self
                .active
                .iter()
                .any(|l| l.pair.0.iter().any(|p| p.id == host.id))
    }

    fn retain(&self, pair: &Pair) -> Option<Pair> {
        let [home, peer] = &pair.0;
        if !self.free(home) || !self.free(peer) {
            return None;
        }
        Some(Pair([
            self.routes.retain_host(home)?,
            self.routes.retain_host(peer)?,
        ]))
    }
}

impl SettingsPane {
    pub fn set_skill_connections(
        session: Option<&CloudSession>,
        mut peers: Vec<(String, Client)>,
        cx: &mut App,
    ) {
        peers.retain(|(_, client)| !client.is_runner());
        if let Some(session) = session
            && (peers.len() > 1 || cx.has_global::<Links>())
        {
            if !cx.has_global::<Links>() {
                cx.set_global(Links::default());
            }
            cx.global_mut::<Links>().replace(session, peers);
        } else if cx.has_global::<Links>() {
            cx.set_global(Links::default());
        }
    }

    pub fn skills_changed(connection: ConnectionId, cx: &App) {
        if let Some(link) = cx
            .try_global::<Links>()
            .and_then(|s| s.for_client(connection))
        {
            let _ = link.signal.try_send(());
        }
    }

    pub(crate) fn observe_skill_sync(cx: &mut Context<Self>) {
        cx.observe_global::<Links>(|pane, cx| {
            if pane.current_tab() != SettingsTab::Skills {
                return;
            }
            let finished = pane
                .client()
                .and_then(|c| cx.global::<Links>().for_client(c.connection_id()))
                .is_some_and(|l| l.state != State::Working);
            if finished {
                pane.refresh(cx);
            }
            cx.notify()
        })
        .detach();
    }
}

pub(super) fn eligible(host: &Host, cx: &App) -> bool {
    cx.try_global::<Links>()
        .is_some_and(|links| links.free(host))
}

pub(super) fn authorized(pair: &Pair, cx: &App) -> Option<Pair> {
    cx.try_global::<Links>()?.retain(pair)
}

pub(super) fn reviewed(pair: &Pair, cx: &mut App) {
    if let Some(pair) = authorized(pair, cx) {
        cx.global_mut::<Links>().reviewed(&pair);
    }
}

pub(super) fn start(pair: &Pair, cx: &mut App) -> bool {
    let Some(lease) = authorized(pair, cx) else {
        return false;
    };
    let (signal, mut rx) = mpsc::channel(1);
    let key = signal.clone();
    let route = lease.clone();
    let worker = cx.spawn(async move |cx| {
        loop {
            let waited = desktop_core::background(async move {
                let _ = tokio::time::timeout(INTERVAL, rx.recv()).await;
                tokio::time::sleep(Duration::from_millis(350)).await;
                let _ = rx.try_recv();
                Ok(rx)
            })
            .await;
            let Ok(receiver) = waited else { break };
            rx = receiver;
            if !cx.update(|cx| mark(&key, State::Working, cx)) {
                break;
            }
            let target = route.clone();
            let result = desktop_core::background(async move {
                let first = target.clone().sync().await?;
                if matches!(first, Outcome::Changed) {
                    return target.sync().await;
                }
                Ok(first)
            })
            .await;
            let state = if matches!(result, Ok(Outcome::Complete)) {
                State::Ready
            } else {
                State::Failed
            };
            if !cx.update(|cx| mark(&key, state, cx)) {
                break;
            }
        }
    });
    cx.global_mut::<Links>().active.push(Link {
        pair: lease,
        state: State::Ready,
        signal,
        _worker: worker,
    });
    true
}

fn mark(signal: &mpsc::Sender<()>, state: State, cx: &mut App) -> bool {
    let links = cx.global_mut::<Links>();
    let Some(link) = links
        .active
        .iter_mut()
        .find(|l| signal.same_channel(&l.signal))
    else {
        return false;
    };
    link.state = state;
    true
}

pub(in crate::skills) struct Controls {
    pub buttons: Vec<ActionButton>,
    pub note: String,
}

pub(in crate::skills) fn controls(ui: &Ui) -> Controls {
    let pair = ui.pane.client().and_then(|client| {
        let links = ui.cx.try_global::<Links>()?;
        let connection = client.connection_id();
        Some((connection, links, client))
    });
    let mut buttons = Vec::new();
    let note = if let Some((connection, links, client)) = pair
        && links.routes.has_peer(client)
    {
        if let Some(link) = links.for_client(connection) {
            let sender = link.signal.clone();
            let stop = Action::new(move |pane, cx| {
                let links = cx.global_mut::<Links>();
                links.active.retain(|l| !sender.same_channel(&l.signal));
                pane.message = None;
            });
            if link.state == State::Failed {
                let retry = Action::new(move |_, cx| SettingsPane::skills_changed(connection, cx));
                buttons.push(ui.button("retry-skills", "Retry", retry));
            }
            buttons.push(ui.button("stop-skills", "Stop Sync", stop));
            let hosts = &link.pair.0;
            let peer = if hosts[0].targets(connection) {
                &hosts[1]
            } else {
                &hosts[0]
            };
            let name = label(peer, hosts);
            match link.state {
                State::Failed => {
                    format!("Couldn’t sync with {name}. Check both machines and try again.")
                }
                State::Working => format!("Syncing skills with {name}…"),
                State::Ready => format!(
                    "Skills and removals sync with {name} until either machine disconnects."
                ),
            }
        } else {
            buttons.push(ui.button("sync-skills", "Sync Skills…", choose()));
            if links.interrupted(client) {
                "Skill sync stopped when the connection changed. Review changes to start again."
                    .into()
            } else {
                "Review changes before syncing skill folders between machines.".into()
            }
        }
    } else if pair.is_some_and(|(_, links, client)| links.interrupted(client)) {
        "Skill sync stopped. Reconnect both machines to start again.".into()
    } else {
        "Connect another machine to sync skills.".into()
    };
    Controls { buttons, note }
}
