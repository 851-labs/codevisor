use super::{Access, BotSandboxGuest, CHANGED, Desk, ReadySandbox};
use crate::desk::DeskEvent;
use anyhow::{Context as _, Result, ensure};
use gpui::{Context, Window};
use std::{sync::Arc, time::Duration};
use tokio::sync::{mpsc, oneshot, watch};

#[derive(Clone)]
pub(super) struct Connection {
    pub access: Arc<Access>,
    current: watch::Receiver<Option<Arc<Access>>>,
    registrar: Registrar,
}

struct Request {
    ready: ReadySandbox,
    refresh: bool,
    acknowledged: oneshot::Sender<()>,
}

#[derive(Clone)]
pub(super) struct Registrar(mpsc::Sender<Request>);

impl Registrar {
    pub fn new(w: &mut Window, cx: &mut Context<Desk>) -> Self {
        let (sender, mut requests) = mpsc::channel::<Request>(1);
        cx.spawn_in(w, async move |weak, cx| {
            while let Some(request) = requests.recv().await {
                if request.acknowledged.is_closed() {
                    continue;
                }
                let _ = weak.update(cx, |desk, cx| {
                    if !desk.visible || !desk.can_connect_draft() || desk.offline.is_some() {
                        return;
                    }
                    cx.emit(DeskEvent::BotGuest {
                        device: request.ready.device_id,
                        sandbox: request.ready.sandbox_id,
                        refresh: request.refresh,
                    });
                    let _ = request.acknowledged.send(());
                });
            }
        })
        .detach();
        Self(sender)
    }
}

impl Connection {
    pub fn new(
        access: Arc<Access>,
        current: watch::Receiver<Option<Arc<Access>>>,
        registrar: Registrar,
    ) -> Self {
        Self {
            access,
            current,
            registrar,
        }
    }

    pub fn check(&self) -> Result<Arc<Access>> {
        ensure!(self.current.has_changed().is_ok(), "{CHANGED}");
        let active = self.current.borrow().clone().context(CHANGED)?;
        ensure!(self.access.still_approved(&active), "{CHANGED}");
        Ok(active)
    }

    pub fn connected(&self, ready: &ReadySandbox) -> Result<Option<BotSandboxGuest>> {
        let active = self.check()?;
        guest(&self.access, &active, ready)
    }

    pub async fn register(&self, ready: &ReadySandbox) -> Result<BotSandboxGuest> {
        tokio::time::timeout(Duration::from_secs(180), async {
            for attempt in 0usize.. {
                if let Some(guest) = self.connected(ready)? {
                    return Ok(guest);
                }
                let (acknowledged, ack) = oneshot::channel();
                let request = Request {
                    ready: ready.clone(),
                    refresh: attempt.is_multiple_of(5),
                    acknowledged,
                };
                self.registrar
                    .0
                    .send(request)
                    .await
                    .map_err(|_| anyhow::anyhow!(CHANGED))?;
                ack.await.context(CHANGED)?;
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            unreachable!()
        })
        .await
        .context("Couldn’t connect to the new sandbox.")?
    }
}

pub(super) fn guest(
    previous: &Access,
    active: &Access,
    ready: &ReadySandbox,
) -> Result<Option<BotSandboxGuest>> {
    let mut matches = active
        .routes
        .iter()
        .filter(|r| r.device.as_ref() == Some(&ready.device_id));
    let Some(route) = matches.next() else {
        return Ok(None);
    };
    ensure!(
        matches.next().is_none()
            && !ready.device_id.trim().is_empty()
            && route.client.is_relayed()
            && route
                .machine
                .machine_id
                .as_ref()
                .is_some_and(|id| !id.trim().is_empty())
            && !previous.routes.iter().any(|r| r.device == route.device
                || r.client.connection_id() == route.client.connection_id()
                || r.machine.id.eq_ignore_ascii_case(&route.machine.id)),
        "Couldn’t verify a new machine for this sandbox."
    );
    Ok(Some(BotSandboxGuest {
        sandbox_id: ready.sandbox_id.clone(),
        device_id: ready.device_id.clone(),
        machine_id: route.machine.id.clone(),
        client: route.client.clone(),
    }))
}
