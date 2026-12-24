mod login;

use super::*;
use aws_lc_rs::digest;
use realtime::Update;
use roster::{Change, Roster};
use std::time::Duration;
use tokio::sync::mpsc;

const SETTLE: Duration = Duration::from_millis(300);

#[derive(Clone, Copy)]
enum RosterLoad {
    Initial,
    Refresh,
}

pub(super) struct RosterRetry {
    load: RosterLoad,
    next: Duration,
    owner: Arc<()>,
    timer: Option<Task<()>>,
}

struct Snapshot {
    machines: Roster,
    #[cfg(feature = "relay")]
    pins: Result<Arc<pins::Pins>>,
}

enum SessionUpdate {
    Hub(Result<Update>),
    Refresh(Result<Snapshot>),
}

enum Effect {
    None,
    Expired,
    CloseRemotes,
    RetryRoster { load: RosterLoad, delay: Duration },
    Reconcile { refresh: bool },
}

impl RosterRetry {
    fn schedule(
        load: RosterLoad,
        delay: Duration,
        schedule: impl FnOnce(Duration, Arc<()>) -> Task<()>,
    ) -> Self {
        let owner = Arc::new(());
        Self {
            load,
            next: restore::next_delay(delay),
            timer: Some(schedule(delay, owner.clone())),
            owner,
        }
    }
}

impl Snapshot {
    async fn fetch(
        cloud: &Cloud,
        token: &Token,
        #[cfg(feature = "relay")] user: &str,
        #[cfg(feature = "relay")] previous: Option<Arc<pins::Pins>>,
    ) -> Result<Self> {
        let machines = cloud.machines(token).await?;
        #[cfg(feature = "relay")]
        let pins = pins::Pins::reconcile(&cloud.origin, user, &machines, previous).await;
        Ok(Self {
            machines,
            #[cfg(feature = "relay")]
            pins,
        })
    }
}

impl AccountPane {
    pub fn selection_scope(&self) -> Option<String> {
        let session = self.session.as_ref()?;
        Some(session.selection_scope(self.origin.as_ref().ok()?))
    }

    pub fn destination_pending(&self, device: &str) -> bool {
        self.session
            .as_ref()
            .is_some_and(|session| session.destination_pending(device))
    }

    pub fn connection_needs_recovery(&self) -> bool {
        if self.busy() || self.committing {
            return false;
        }
        self.session.as_ref().map_or_else(
            || self.restore.waiting_to_retry(),
            Session::connection_needs_recovery,
        )
    }

    fn hub(
        cloud: Cloud,
        token: Token,
        identity: Arc<Identity>,
        cx: &mut Context<Self>,
    ) -> Task<()> {
        cx.spawn(async move |weak, cx| {
            let (tx, mut rx) = mpsc::channel(32);
            let owner = token.clone();
            let work = desktop_core::background(async move {
                realtime::maintain(cloud, token, identity, tx).await;
                Ok(())
            });
            let updates = async {
                while let Some(update) = rx.recv().await {
                    if weak
                        .update(cx, |pane, cx| {
                            pane.apply_update(&owner, SessionUpdate::Hub(update), cx);
                            cx.notify();
                        })
                        .is_err()
                    {
                        break;
                    }
                }
            };
            futures_util::future::join(work, updates).await.0.ok();
        })
    }

    fn apply_update(&mut self, owner: &Token, update: SessionUpdate, cx: &mut Context<Self>) {
        let Some(session) = &mut self.session else {
            return;
        };
        match session.apply(owner, update) {
            Effect::None => {}
            Effect::Expired => self.fail(Problem::Expired, cx),
            Effect::RetryRoster { load, delay } => {
                session.roster_retry = Some(RosterRetry::schedule(load, delay, |delay, owner| {
                    Self::roster_timer(delay, owner, cx)
                }));
            }
            Effect::CloseRemotes => {
                #[cfg(feature = "relay")]
                self.close_remotes(true, cx);
            }
            Effect::Reconcile { refresh } => {
                #[cfg(feature = "relay")]
                self.reconcile_remotes(cx);
                if refresh {
                    self.refresh_machines(SETTLE, cx);
                }
            }
        }
    }

    fn roster_timer(delay: Duration, owner: Arc<()>, cx: &mut Context<Self>) -> Task<()> {
        cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(delay).await;
            let _ = weak.update(cx, |pane, cx| {
                if let Some(session) = &mut pane.session
                    && session.take_roster_timer(&owner)
                {
                    pane.refresh_machines(Duration::ZERO, cx);
                }
            });
        })
    }

    pub fn refresh_roster(&mut self, cx: &mut Context<Self>) {
        if self
            .session
            .as_ref()
            .is_some_and(|session| session.refresh.is_none())
        {
            self.refresh_machines(Duration::ZERO, cx);
        }
    }

    pub(super) fn refresh_machines(&mut self, delay: Duration, cx: &mut Context<Self>) {
        let Some((cloud, token)) = self.credentials() else {
            return;
        };
        let Some(session) = &mut self.session else {
            return;
        };
        session.interrupt_roster_retry(delay);
        #[cfg(feature = "relay")]
        let user = session.user.id.clone();
        #[cfg(feature = "relay")]
        let previous = session.remotes.pins.as_ref().ok().cloned();
        let owner = token.clone();
        session.refresh = Some(desktop_ui::run(
            cx,
            async move {
                if !delay.is_zero() {
                    tokio::time::sleep(delay).await;
                }
                Ok(Snapshot::fetch(
                    &cloud,
                    &token,
                    #[cfg(feature = "relay")]
                    &user,
                    #[cfg(feature = "relay")]
                    previous,
                )
                .await)
            },
            move |pane, result, cx| {
                let update = SessionUpdate::Refresh(result.unwrap_or(Err(Problem::Network)));
                pane.apply_update(&owner, update, cx);
            },
        ));
        cx.notify();
    }

    pub fn session_identity(&self, api: &str, token: &str) -> Option<SessionIdentity> {
        let session = self.session.as_ref()?;
        (self.cloud.as_ref()?.api.as_str() == api && session.token.value() == token)
            .then(|| session.token.identity())
    }

    pub fn expire_session(&mut self, identity: &SessionIdentity, cx: &mut Context<Self>) {
        if self
            .session
            .as_ref()
            .is_some_and(|session| identity.matches(&session.token))
        {
            self.fail(Problem::Expired, cx);
        }
    }

    pub fn network_changed(&mut self, cx: &mut Context<Self>) {
        let Some((cloud, token)) = self.credentials() else {
            self.resume_restore(crate::restore::Retry::NetworkChanged, cx);
            return;
        };
        let Some(identity) = self.identity.clone() else {
            return;
        };
        let Some(session) = &mut self.session else {
            return;
        };
        #[cfg(feature = "relay")]
        session.remotes.network_changed();
        session._hub = Self::hub(cloud, token, identity, cx);
        self.refresh_machines(Duration::ZERO, cx);
    }
}

impl Session {
    fn selection_scope(&self, origin: &Origin) -> String {
        let mut hash = digest::Context::new(&digest::SHA256);
        hash.update(b"codevisor-desktop-selection-v1\0");
        hash.update(origin.as_str().as_bytes());
        hash.update(b"\0");
        hash.update(self.user.id.as_bytes());
        hex::encode(hash.finish().as_ref())
    }

    #[cfg(not(feature = "relay"))]
    fn destination_pending(&self, _: &str) -> bool {
        false
    }

    #[cfg(feature = "relay")]
    fn destination_pending(&self, device: &str) -> bool {
        if device.trim().is_empty() || self.protected_local_id() == Some(device) {
            return false;
        }
        if let Some(retry) = &self.roster_retry
            && matches!(retry.load, RosterLoad::Initial)
        {
            return retry.timer.is_some() || self.refresh.is_some();
        }
        self.remotes.destination_pending(&self.roster, device)
    }

    pub(super) fn sign_out(self) -> impl Iterator<Item = AccountEvent> {
        #[cfg(feature = "relay")]
        let closed = {
            let mut remotes = self.remotes;
            remotes.close()
        };
        #[cfg(not(feature = "relay"))]
        let closed = Vec::new();
        closed.into_iter().chain([AccountEvent::SignedOut])
    }

    pub(super) fn protected_local_id(&self) -> Option<&str> {
        self.local_machine
            .as_ref()
            .map(|machine| machine.id.as_str())
    }

    pub(super) fn is_local(&self, id: &str) -> bool {
        self.protected_local_id() == Some(id) && self.roster.get(id).is_some()
    }

    fn connection_needs_recovery(&self) -> bool {
        self.refresh.is_none()
            && (self.waiting_for_roster() || self.hub_error.is_some_and(Problem::retryable))
    }

    pub(super) fn waiting_for_roster(&self) -> bool {
        self.roster_retry
            .as_ref()
            .is_some_and(|retry| retry.timer.is_some())
    }

    fn take_roster_timer(&mut self, owner: &Arc<()>) -> bool {
        self.roster_retry
            .as_mut()
            .is_some_and(|retry| Arc::ptr_eq(&retry.owner, owner) && retry.timer.take().is_some())
    }

    fn interrupt_roster_retry(&mut self, delay: Duration) {
        let Some(retry) = &mut self.roster_retry else {
            return;
        };
        let waiting = retry.timer.take().is_some();
        if waiting && delay.is_zero() {
            retry.next = restore::INITIAL_DELAY;
        }
    }

    fn apply(&mut self, owner: &Token, update: SessionUpdate) -> Effect {
        if !self.token.same_instance(owner) {
            return Effect::None;
        }
        match update {
            SessionUpdate::Hub(Err(Problem::Expired))
            | SessionUpdate::Refresh(Err(Problem::Expired)) => Effect::Expired,
            SessionUpdate::Hub(Err(problem)) => {
                self.hub_error = Some(problem);
                if self.roster_retry.is_none() {
                    self.refresh = None;
                }
                Effect::CloseRemotes
            }
            SessionUpdate::Hub(Ok(update)) => {
                let changed = self.receive(update);
                Effect::Reconcile {
                    refresh: changed && !self.waiting_for_roster(),
                }
            }
            SessionUpdate::Refresh(result) => self.refreshed(result),
        }
    }

    fn refreshed(&mut self, result: Result<Snapshot>) -> Effect {
        self.refresh = None;
        let retry = self.roster_retry.take();
        match result {
            Ok(snapshot) => {
                self.refresh_error = None;
                self.roster = snapshot.machines;
                #[cfg(feature = "relay")]
                {
                    self.remotes.pins = snapshot.pins;
                }
                Effect::Reconcile { refresh: false }
            }
            Err(problem) => {
                self.refresh_error = Some(problem);
                if !problem.retryable() {
                    return Effect::None;
                }
                let (load, delay) = match retry {
                    Some(retry) => (retry.load, retry.next),
                    None => (RosterLoad::Refresh, restore::INITIAL_DELAY),
                };
                Effect::RetryRoster { load, delay }
            }
        }
    }

    fn receive(&mut self, update: Update) -> bool {
        match update {
            Update::Welcome {
                machines,
                #[cfg(feature = "relay")]
                config,
            } => {
                let reconnecting = self.hub_error.take().is_some();
                #[cfg(feature = "relay")]
                self.remotes.configure(config);
                self.roster.apply(Change::Replace(machines)) || reconnecting
            }
            Update::Change(change) => self.roster.apply(change),
        }
    }
}

#[cfg(test)]
mod tests;
