mod login;

use super::*;
use realtime::Update;
use roster::{Change, Roster};
use std::time::Duration;
use tokio::sync::mpsc;

const SETTLE: Duration = Duration::from_millis(300);

struct Snapshot {
    machines: Roster,
    #[cfg(feature = "relay")]
    pins: Result<Arc<pins::Pins>>,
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
    fn hub(
        cloud: Cloud,
        token: Token,
        identity: Arc<Identity>,
        cx: &mut Context<Self>,
    ) -> Task<()> {
        cx.spawn(async move |weak, cx| {
            let (tx, mut rx) = mpsc::channel(32);
            let work = desktop_core::background(async move {
                realtime::maintain(cloud, token, identity, tx).await;
                Ok(())
            });
            let updates = async {
                while let Some(update) = rx.recv().await {
                    if weak
                        .update(cx, |pane, cx| {
                            pane.apply_hub(update, cx);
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

    fn apply_hub(&mut self, update: Result<Update>, cx: &mut Context<Self>) {
        let Some(session) = &mut self.session else {
            return;
        };
        match update {
            Err(Problem::Expired) => self.fail(Problem::Expired, cx),
            Err(problem) => {
                session.hub_error = Some(problem);
                session.refresh = None;
                #[cfg(feature = "relay")]
                self.close_remotes(cx);
            }
            Ok(update) => {
                let refresh = session.receive(update);
                #[cfg(feature = "relay")]
                self.reconcile_remotes(cx);
                if refresh {
                    self.refresh_machines(SETTLE, cx);
                }
            }
        }
    }

    pub(super) fn refresh_machines(&mut self, delay: Duration, cx: &mut Context<Self>) {
        let Some((cloud, token)) = self.credentials() else {
            return;
        };
        let Some(session) = &mut self.session else {
            return;
        };
        #[cfg(feature = "relay")]
        let user = session.user.id.clone();
        #[cfg(feature = "relay")]
        let previous = session.remotes.pins.as_ref().ok().cloned();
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
            |pane, result, cx| {
                pane.refreshed(result.unwrap_or(Err(Problem::Network)), cx);
            },
        ));
        cx.notify();
    }

    fn refreshed(&mut self, result: Result<Snapshot>, cx: &mut Context<Self>) {
        let Some(session) = &mut self.session else {
            return;
        };
        session.refresh = None;
        match result {
            Ok(snapshot) => {
                session.refresh_error = None;
                session.roster = snapshot.machines;
                #[cfg(feature = "relay")]
                {
                    session.remotes.pins = snapshot.pins;
                    self.reconcile_remotes(cx);
                }
            }
            Err(Problem::Expired) => self.fail(Problem::Expired, cx),
            Err(problem) => session.refresh_error = Some(problem),
        }
    }

    /// Forward network transitions from the host while signed in.
    pub fn network_changed(&mut self, cx: &mut Context<Self>) {
        let Some((cloud, token)) = self.credentials() else {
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
    pub(super) fn is_local(&self, id: &str) -> bool {
        self.local_machine
            .as_ref()
            .is_some_and(|local| local.id == id)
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
                self.roster.apply(Change::Replace(machines))
                    || reconnecting
                    || self.refresh_error.is_some()
            }
            Update::Change(change) => self.roster.apply(change),
        }
    }
}

#[cfg(test)]
mod tests;
