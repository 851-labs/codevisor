mod registration;
#[cfg(test)]
mod tests;

use super::Desk;
use crate::launch::Route;
use anyhow::{Context as _, Result, ensure};
use desktop_bots::{
    BotSandboxFuture, BotSandboxGuest, BotSandboxProfile, BotSandboxRequest, BotSandboxReservation,
    BotSandboxes,
};
use desktop_core::{Client, ConnectionId};
use desktop_machines::{
    ChatMachines, CloudSession, ReadySandbox, SandboxProfile, SandboxRequest, SandboxReservation,
};
use gpui::{Context, Window};
use registration::{Connection, Registrar};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::sync::watch;

const CHANGED: &str =
    "The sandbox destination changed. Reopen the editor and choose the machine again.";

pub(in crate::desk) struct Service {
    live: watch::Sender<Option<Arc<Access>>>,
    registrar: Registrar,
}

struct Access {
    cloud: CloudSession,
    routes: Vec<Route>,
    channel: &'static str,
}

impl Access {
    fn composer(&self, connection: ConnectionId) -> Result<&Route> {
        let mut routes = self
            .routes
            .iter()
            .filter(|r| r.client.connection_id() == connection);
        let route = routes.next().context(CHANGED)?;
        ensure!(routes.next().is_none(), "{CHANGED}");
        Ok(route)
    }

    fn current(&self, route: &Route) -> bool {
        self.composer(route.client.connection_id())
            .is_ok_and(|active| {
                active.machine.id == route.machine.id
                    && active.machine.machine_id == route.machine.machine_id
                    && active.device == route.device
            })
    }

    fn still_approved(&self, current: &Self) -> bool {
        self.cloud.same_session(&current.cloud)
            && self.channel == current.channel
            && self.routes.iter().all(|route| current.current(route))
    }
}

impl Service {
    pub(in crate::desk) fn new(w: &mut Window, cx: &mut Context<Desk>) -> Self {
        Self {
            live: watch::channel(None).0,
            registrar: Registrar::new(w, cx),
        }
    }

    pub(super) fn configure(
        &self,
        desk: &Desk,
        cx: &Context<Desk>,
    ) -> Option<Arc<dyn BotSandboxes>> {
        let access = desk
            .cloud
            .as_ref()
            .filter(|_| desk.visible && desk.offline.is_none() && desk.can_connect_draft())
            .map(|cloud| {
                Arc::new(Access {
                    cloud: cloud.clone(),
                    routes: desk.launch_routes(),
                    channel: if desk
                        .profile
                        .read(cx)
                        .preferences
                        .settings
                        .alpha_updates_enabled
                    {
                        "alpha"
                    } else {
                        "stable"
                    },
                })
            });
        self.live.send_replace(access.clone());
        Some(Arc::new(Bridge {
            context: Connection::new(access?, self.live.subscribe(), self.registrar.clone()),
            catalogs: Arc::default(),
        }))
    }
}

struct Bridge {
    context: Connection,
    catalogs: Arc<Mutex<HashMap<ConnectionId, ChatMachines>>>,
}

fn choice(profile: &SandboxProfile) -> BotSandboxProfile {
    let detail = [
        profile.account_name.as_deref(),
        profile.host_name.as_deref(),
    ]
    .into_iter()
    .flatten()
    .filter(|s| !s.trim().is_empty())
    .collect::<Vec<_>>()
    .join(" · ");
    let unavailable = (!profile.is_available()).then(|| {
        profile
            .availability
            .reason()
            .unwrap_or("Checking availability…")
            .to_owned()
    });
    BotSandboxProfile {
        id: profile.id.clone(),
        name: profile.name.clone(),
        machine_noun: profile.machine_noun.clone(),
        detail: (!detail.is_empty()).then_some(detail),
        unavailable,
    }
}

impl BotSandboxes for Bridge {
    fn profiles(&self, composer: Client) -> BotSandboxFuture<Vec<BotSandboxProfile>> {
        let context = self.context.clone();
        let catalogs = self.catalogs.clone();
        Box::pin(async move {
            context.check()?;
            let access = &context.access;
            let key = composer.connection_id();
            let source = access.composer(key)?;
            source.verify().await?;
            let peers = access
                .routes
                .iter()
                .map(|r| (r.machine.id.clone(), r.client.clone()))
                .collect();
            let catalog = ChatMachines::load(composer, Some(access.cloud.clone()), peers).await?;
            context.check()?;
            let items = catalog.profiles.iter().map(choice).collect();
            catalogs
                .lock()
                .map_err(|_| anyhow::anyhow!(CHANGED))?
                .insert(key, catalog);
            Ok(items)
        })
    }

    fn reserve(&self, request: BotSandboxRequest) -> Result<Arc<dyn BotSandboxReservation>> {
        self.context.check()?;
        let key = request.composer.connection_id();
        let source = self.context.access.composer(key)?;
        let catalogs = self.catalogs.lock().map_err(|_| anyhow::anyhow!(CHANGED))?;
        let catalog = catalogs.get(&key).context(CHANGED)?;
        let profile = catalog.profile(&request.profile.id).context(CHANGED)?;
        ensure!(
            choice(profile) == request.profile && profile.is_available(),
            "{CHANGED}"
        );
        let spec = SandboxRequest {
            sandbox_id: request.sandbox_id,
            profile_id: request.profile.id,
            project_id: request.project_id,
            harness_id: Some(request.harness_id),
            release_channel: self.context.access.channel.into(),
        };
        let reservation = SandboxReservation::for_bot(catalog, spec, &request.project_name)?;
        Ok(Arc::new(Reservation {
            context: self.context.clone(),
            source: source.clone(),
            reservation,
            guest: Arc::default(),
        }))
    }
}

#[derive(Clone)]
struct Reservation {
    context: Connection,
    source: Route,
    reservation: SandboxReservation,
    guest: Arc<std::sync::OnceLock<RegisteredGuest>>,
}

struct RegisteredGuest {
    ready: ReadySandbox,
    connection: ConnectionId,
    machine: String,
}

impl RegisteredGuest {
    fn matches(&self, guest: &BotSandboxGuest) -> bool {
        self.connection == guest.client.connection_id() && self.machine == guest.machine_id
    }
}

impl BotSandboxReservation for Reservation {
    fn start(&self) -> BotSandboxFuture<BotSandboxGuest> {
        let this = self.clone();
        Box::pin(async move {
            this.context.check()?;
            this.source.verify().await?;
            this.context.check()?;
            let ready = this.reservation.start_unclaimed().await?;
            ensure!(
                this.reservation.sandbox_id() == ready.sandbox_id,
                "{CHANGED}"
            );
            let guest = this.context.register(&ready).await?;
            let registered = this.guest.get_or_init(|| RegisteredGuest {
                ready: ready.clone(),
                connection: guest.client.connection_id(),
                machine: guest.machine_id.clone(),
            });
            ensure!(
                registered.ready == ready && registered.matches(&guest),
                "{CHANGED}"
            );
            Ok(guest)
        })
    }

    fn claim(&self, workspace: String) -> BotSandboxFuture<()> {
        let this = self.clone();
        Box::pin(async move {
            this.context.check()?;
            let guest = this.guest.get().context(CHANGED)?;
            let current = this.context.connected(&guest.ready)?.context(CHANGED)?;
            ensure!(guest.matches(&current), "{CHANGED}");
            let linked = this.reservation.claim(&workspace).await?;
            ensure!(linked == guest.ready, "{CHANGED}");
            Ok(())
        })
    }

    fn cancel(&self) -> BotSandboxFuture<()> {
        let reservation = self.reservation.clone();
        Box::pin(async move { reservation.cancel().await })
    }
}
