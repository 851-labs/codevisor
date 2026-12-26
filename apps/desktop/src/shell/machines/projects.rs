use super::{Routes, Shell};
use crate::{
    desk::{Desk, ProjectUpdate},
    profile::sidebar::projects::{Fleet, Job, Registry, Scope},
};
use desktop_core::ConnectionId;
use desktop_projects::defaults::{self, Decision, Inventory};
use desktop_ui::project_defaults::{self, Edit};
use gpui::{App, Context, Entity, Task};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Delivery {
    routes: Routes,
    active: Option<(Request, Task<()>)>,
    retry: HashMap<Uuid, Instant>,
    timer: Option<Task<()>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Request {
    id: Uuid,
    source: ConnectionId,
    target: ConnectionId,
}

impl From<&Job> for Request {
    fn from(job: &Job) -> Self {
        Self {
            id: job.id,
            source: job.source.1.connection_id(),
            target: job.target.1.connection_id(),
        }
    }
}

impl Shell {
    pub(in crate::shell) fn listen_for_project_defaults(cx: &mut Context<Self>) {
        let shell = cx.weak_entity();
        project_defaults::listen(cx, move |edit, cx| {
            let _ = shell.update(cx, |shell, cx| shell.project_sync(Some(edit), cx));
        });
    }

    pub(in crate::shell) fn stop_project_sync(&mut self, cx: &mut App) {
        self.machines.projects = Delivery::default();
        project_defaults::publish(Default::default(), cx);
    }

    pub(super) fn forget_project_machine(&mut self, device: &str, cx: &mut Context<Self>) {
        let mut registry = self.profile.read(cx).preferences.shared_projects.clone();
        registry.forget(device);
        self.save_projects(registry, cx);
        self.stop_project_sync(cx);
    }

    pub(super) fn configure_project_defaults(&mut self, routes: &Routes, cx: &mut Context<Self>) {
        if self.cloud.is_none() || routes.account.is_none() || self.resetting {
            self.stop_project_sync(cx);
            return;
        }
        self.machines.projects.routes = routes.clone();
        self.project_sync(None, cx);
    }

    pub(in crate::shell) fn projects_changed(
        &mut self,
        desk: Entity<Desk>,
        _: &ProjectUpdate,
        cx: &mut Context<Self>,
    ) {
        if self.resetting || !self.desks.iter().any(|entry| entry.desk == desk) {
            return;
        }
        if desk.read(cx).verified_navigation().is_some()
            && let Some(view) = self
                .settings()
                .and_then(|scene| scene.read(cx).view().cloned())
        {
            let connection = desk.read(cx).connected_client().connection_id();
            view.update(cx, |pane, cx| pane.project_changed(connection, cx));
        }
        if self.machines.projects.routes.account.is_some() {
            self.project_sync(None, cx);
        }
    }

    fn project_sync(&mut self, edit: Option<Edit>, cx: &mut Context<Self>) {
        let routes = &self.machines.projects.routes;
        let Some(account) = routes
            .account
            .as_deref()
            .filter(|_| !self.resetting && self.cloud.is_some())
        else {
            return;
        };
        let Some(access) = self.machines.access.as_ref() else {
            return;
        };
        let online = self
            .desks
            .iter()
            .filter_map(|entry| {
                let desk = entry.desk.read(cx);
                desk.verified_navigation()?;
                let client = desk.connected_client();
                let device = routes.devices.get(&client.connection_id())?;
                if !routes.approved(desk.machine_id(), &client)
                    || client.verified_server_id() != Some(desk.machine_id())
                    || (client.is_relayed() && !self.owns_relay(device, &client, cx))
                {
                    return None;
                }
                let host = Scope::verified(account, desk.owner(), device, access)?;
                Some((host, (desk.machine().clone(), client)))
            })
            .collect();
        let account = account.to_owned();
        let fleet = Fleet {
            account: &account,
            access,
            online,
        };
        let mut registry = self.profile.read(cx).preferences.shared_projects.clone();
        registry.reconcile(&fleet);
        for entry in &self.desks {
            let desk = entry.desk.read(cx);
            let connection = desk.connected_client().connection_id();
            if fleet
                .online
                .iter()
                .any(|(_, (_, client))| client.connection_id() == connection)
                && let Some(nav) = desk.verified_navigation()
            {
                registry.observe(
                    &fleet,
                    connection,
                    Inventory::collect(desk.machine_id(), &nav.projects, &nav.active_imports()),
                );
            }
        }
        if let Some(edit) = edit {
            registry.edit(&fleet, edit);
        }
        let jobs = registry.jobs(&fleet).collect::<Vec<_>>();
        let next = self.machines.projects.next(jobs, cx);
        let saving = next.as_ref().map(|job| job.id).or_else(|| {
            self.machines
                .projects
                .active
                .as_ref()
                .map(|(request, _)| request.id)
        });
        project_defaults::publish(registry.overview(&fleet, saving), cx);
        self.save_projects(registry, cx);
        if let Some(job) = next {
            self.deliver_project_default(job, cx);
        }
    }

    fn save_projects(&self, registry: Registry, cx: &mut App) {
        if self.profile.read(cx).preferences.shared_projects != registry {
            self.profile.update(cx, |profile, _| {
                profile.preferences.shared_projects = registry;
                profile.save();
            });
        }
    }

    fn deliver_project_default(&mut self, job: Job, cx: &mut Context<Self>) {
        let request = Request::from(&job);
        let task = desktop_ui::run(
            cx,
            async move {
                tokio::time::timeout(
                    Duration::from_secs(40),
                    defaults::deliver(job.source, job.from, job.target, job.to, job.change),
                )
                .await?
            },
            move |shell, result, cx| {
                let delivery = &mut shell.machines.projects;
                if delivery
                    .active
                    .as_ref()
                    .is_none_or(|(running, _)| *running != request)
                {
                    return;
                }
                delivery.active = None;
                match result {
                    Ok(result @ (Decision::Done | Decision::Conflict)) => {
                        let mut registry =
                            shell.profile.read(cx).preferences.shared_projects.clone();
                        registry.complete(request.id, result);
                        shell.save_projects(registry, cx);
                    }
                    _ => {
                        delivery
                            .retry
                            .insert(request.id, Instant::now() + Duration::from_secs(30));
                    }
                }
                shell.project_sync(None, cx);
            },
        );
        self.machines.projects.active = Some((request, task));
    }
}

impl Delivery {
    fn next(&mut self, jobs: Vec<Job>, cx: &mut Context<Shell>) -> Option<Job> {
        self.timer = None;
        if let Some((running, _)) = &self.active {
            if jobs.iter().any(|job| Request::from(job) == *running) {
                return None;
            }
            self.active = None;
        }
        let now = Instant::now();
        self.retry
            .retain(|id, when| *when > now && jobs.iter().any(|job| job.id == *id));
        if let Some(ready) = jobs
            .into_iter()
            .find(|job| !self.retry.contains_key(&job.id))
        {
            return Some(ready);
        }
        if let Some(next) = self.retry.values().min() {
            let after = next.saturating_duration_since(now);
            self.timer = Some(cx.spawn(async move |weak, cx| {
                cx.background_executor().timer(after).await;
                let _ = weak.update(cx, |shell, cx| shell.project_sync(None, cx));
            }));
        }
        None
    }
}
