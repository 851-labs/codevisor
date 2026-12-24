mod picker;
mod routes;

use super::{
    Catalog, LaunchEvent, Launcher, Menu, Target, draft::Destination, machine_picker::Choice,
};
use desktop_core::{Client, ConnectionId, navigation::Machine};
use desktop_machines::{ChatAvailability, ChatMachine, ChatMachines, CloudSession};
use desktop_projects::Selection;
use desktop_ui::run;
use gpui::{Context, Task, Window};
pub(crate) use routes::Route;

#[derive(Default)]
pub(super) struct Fleet {
    routes: Vec<Route>,
    pub(super) cloud: Option<CloudSession>,
    pub catalog: ChatMachines,
    loading: Option<Task<()>>,
    switching: Option<Task<()>>,
    waiting: Option<Pending>,
    dirty: bool,
    pub channel: String,
    pub notice: Option<String>,
}

struct Pending {
    machine: String,
    device: String,
}

impl Fleet {
    pub fn can_connect(&self) -> bool {
        self.cloud.is_some()
    }

    pub(super) fn has_runner(&self, sandbox: &str) -> bool {
        self.routes
            .iter()
            .any(|route| route.client.runner_sandbox_id() == Some(sandbox))
    }

    fn fallback(&self, owner: &str) -> ChatMachines {
        let mut catalog = ChatMachines::default();
        catalog.machines = self
            .route(owner)
            .into_iter()
            .map(|r| ChatMachine {
                id: r.machine.id.clone(),
                name: r.machine.name.clone(),
                is_current: true,
                online: true,
                device_id: r.device.clone(),
                icon: None,
                connection_id: Some(r.client.connection_id()),
                features: r.machine.features.clone(),
                capabilities: Vec::new(),
                availability: ChatAvailability::Available,
            })
            .collect();
        catalog
    }

    pub fn waiting_for_connection(&self) -> bool {
        self.waiting.is_some()
    }
    pub fn switching(&self) -> bool {
        self.switching.is_some()
    }

    pub fn route(&self, machine: &str) -> Option<&Route> {
        routes::unique(&self.routes, machine)
    }

    pub fn device(&self, id: &str) -> Option<&Route> {
        let mut candidates = self
            .routes
            .iter()
            .filter(|route| route.device.as_deref() == Some(id));
        let first = candidates.next()?;
        (candidates.next().is_none() && self.route(&first.machine.id).is_some()).then_some(first)
    }

    pub fn projects(&self) -> Vec<(String, String, Client)> {
        self.routes
            .iter()
            .filter(|r| !r.client.is_runner() && self.route(&r.machine.id).is_some())
            .map(Route::choice)
            .collect()
    }

    pub fn visible(&self) -> bool {
        self.catalog.machines.len() > 1
            || !self.catalog.profiles.is_empty()
            || self.routes.len() > 1 && self.can_connect()
    }
}

impl Launcher {
    pub(super) fn routed(&self) -> bool {
        match &self.draft.destination {
            None => self.draft.machine == self.draft.owner,
            Some(dest) => self.fleet.route(&self.draft.machine).is_some_and(|route| {
                route.matches(dest) && route.client.connection_id() == self.client.connection_id()
            }),
        }
    }

    pub fn connection(&self) -> Option<ConnectionId> {
        self.routed().then(|| self.client.connection_id())
    }

    pub fn set_routes(
        &mut self,
        routes: Vec<Route>,
        cloud: Option<CloudSession>,
        alpha: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let old = self.routed();
        let prior = self.client.connection_id();
        let changed_cloud = match (&self.fleet.cloud, &cloud) {
            (Some(a), Some(b)) => !a.same_session(b),
            (None, None) => false,
            _ => true,
        };
        let revoked = self.fleet.cloud.is_some() && changed_cloud;
        let changed_routes = !routes::same(&self.fleet.routes, &routes);
        self.fleet.routes = routes;
        self.fleet.channel = if alpha { "alpha" } else { "stable" }.into();
        self.fleet.cloud = cloud;
        if !changed_cloud && !changed_routes && self.fleet.waiting.is_none() && !self.sandbox.busy()
        {
            return;
        }
        if let Some(Menu::Picker(_, picker)) = &self.menu {
            picker.update(cx, |picker, cx| {
                picker.set_routes(self.fleet.projects(), w, cx)
            });
        }
        if let Some(saved) = &self.draft.destination
            && let Some(route) = self
                .fleet
                .route(&saved.server)
                .filter(|route| route.matches(saved))
        {
            self.client = route.client.clone();
        }
        let moved = self.client.connection_id() != prior;
        if revoked || moved || !self.routed() {
            if self.fleet.waiting.take().is_some() {
                self.fleet.notice =
                    Some("The connection changed. Choose the machine again.".into());
            }
            self.fleet.switching = None;
            self.revoke_sandbox(cx);
        }
        if !self.routed() {
            self.clear_destination_state(cx);
            self.fleet.notice = Some("The draft’s machine is disconnected or changed. Reconnect or choose a different machine.".into());
        } else if !old || moved {
            self.clear_destination_state(cx);
            self.fleet.notice = None;
            self.reload(cx);
        }
        self.sync_sandbox_route(w, cx);
        self.fleet.loading = None;
        self.fleet.catalog = self.fleet.fallback(&self.draft.owner);
        self.fleet.dirty = self.fleet.can_connect();
        if self.fleet.waiting.is_some()
            || matches!(self.menu, Some(Menu::Machine(_)))
            || self.draft.sandbox.is_some()
        {
            self.refresh_machines(cx);
        }
        cx.notify();
    }

    pub(super) fn load_pending_machines(&mut self, cx: &mut Context<Self>) {
        if self.fleet.dirty {
            self.refresh_machines(cx);
        }
    }

    pub(super) fn clear_destination_state(&mut self, cx: &mut Context<Self>) {
        self.loading = None;
        self.resolving = None;
        if !self.draft.identity.created()
            && let Target::Project(project, _) = &self.draft.target
        {
            self.draft.target = Target::Pending(project.clone());
        }
        self.sending = None;
        self.menu = None;
        self.catalog = Catalog::default();
        self.selection = Default::default();
        self.send_error = None;
        self.error = None;
        self.reset_skills(cx);
    }

    fn refresh_machines(&mut self, cx: &mut Context<Self>) {
        self.fleet.dirty = false;
        if !self.fleet.can_connect() {
            self.fleet.loading = None;
            self.fleet.catalog = self.fleet.fallback(&self.draft.owner);
            self.refresh_machine_picker(cx);
            return;
        }
        let Some(source) = self
            .fleet
            .route(&self.draft.machine)
            .filter(|_| self.routed())
            .or_else(|| self.fleet.route(&self.draft.owner))
            .cloned()
        else {
            self.fleet.loading = None;
            self.fleet.catalog = ChatMachines::default();
            self.fleet.waiting = None;
            self.refresh_machine_picker(cx);
            return;
        };
        let cloud = self.fleet.cloud.clone();
        let peers = self
            .fleet
            .projects()
            .into_iter()
            .map(|(id, _, client)| (id, client))
            .collect();
        let source_id = source.machine.id.clone();
        self.fleet.loading =
            Some(run(
                cx,
                async move {
                    source.verify().await?;
                    let catalog = ChatMachines::load(source.client, cloud, peers).await?;
                    anyhow::ensure!(
                        catalog
                            .machines
                            .iter()
                            .all(|row| !row.is_current || row.id == source_id),
                        "The current machine changed."
                    );
                    Ok(catalog)
                },
                |this, result, cx| {
                    this.fleet.loading = None;
                    match result {
                        Ok(catalog) => {
                            this.fleet.catalog = catalog;
                            if this
                                .fleet
                                .waiting
                                .as_ref()
                                .is_some_and(|pending| this.fleet.device(&pending.device).is_some())
                                && let Some(pending) = this.fleet.waiting.take()
                            {
                                if this.fleet.catalog.machine(&pending.machine).is_some_and(
                                    |item| {
                                        item.is_available()
                                            && item.device_id.as_ref() == Some(&pending.device)
                                    },
                                ) {
                                    this.choose_machine(pending.machine, cx);
                                } else {
                                    this.fleet.notice = Some(
                                        "The connected machine changed. Refresh the machine list."
                                            .into(),
                                    );
                                }
                            }
                        }
                        Err(error) => {
                            this.fleet.catalog = this.fleet.fallback(&this.draft.owner);
                            if this.fleet.waiting.take().is_some()
                                || matches!(this.menu, Some(Menu::Machine(_)))
                                || this.draft.sandbox.is_some()
                            {
                                this.fleet.notice = Some(error.to_string());
                            }
                        }
                    }
                    this.refresh_machine_picker(cx);
                },
            ));
        self.refresh_machine_picker(cx);
    }

    pub fn connection_failed(&mut self, device: &str, message: &str, cx: &mut Context<Self>) {
        if self.sandbox_failed(device, message, cx) {
            return;
        }
        if self
            .fleet
            .waiting
            .as_ref()
            .is_some_and(|pending| pending.device == device)
        {
            self.fleet.waiting = None;
            self.fleet.notice = Some(message.into());
            cx.notify();
        }
    }

    pub(crate) fn choose_machine(&mut self, id: String, cx: &mut Context<Self>) {
        if self.readonly() || self.draft.target.pane().is_some() {
            return;
        }
        if self.draft.identity.configuration_bound() && (self.routed() || id != self.draft.machine)
        {
            self.fleet.notice =
                Some("Reconnect the original machine to finish sending this draft.".into());
            return;
        }
        self.fleet.waiting = None;
        if id != self.draft.owner {
            let Some(item) = self.fleet.catalog.machine(&id) else {
                self.fleet.notice = Some("Refresh the machine list before switching.".into());
                return;
            };
            if !item.is_available() {
                if self.fleet.can_connect()
                    && item.online
                    && item.connection_id.is_none()
                    && let Some(device) = item.device_id.clone()
                {
                    self.fleet.waiting = Some(Pending {
                        machine: id,
                        device: device.clone(),
                    });
                    self.fleet.notice = Some(format!("Connecting to {}…", item.name));
                    cx.emit(LaunchEvent::Connect {
                        device,
                        sandbox: None,
                    });
                } else {
                    self.fleet.notice = item.availability.reason().map(str::to_owned);
                }
                return;
            }
            if self.fleet.route(&id).is_none_or(|route| {
                Some(route.client.connection_id()) != item.connection_id
                    || route.device != item.device_id
            }) {
                self.fleet.notice =
                    Some("The selected connection changed. Refresh the machine list.".into());
                return;
            }
        }
        if self.draft.identity.configuration_bound() {
            self.fleet.notice = Some("The connected machine doesn’t match the saved draft.".into());
            return;
        }
        let Some(to) = self.fleet.route(&id).cloned() else {
            return;
        };
        if to.client.connection_id() == self.client.connection_id() && self.routed() {
            self.clear_sandbox(cx);
            self.fleet.notice = None;
            self.save_draft(cx);
            return;
        }
        let from = self
            .fleet
            .route(&self.draft.machine)
            .filter(|_| self.routed())
            .cloned();
        let pin = to.client.connection_id();
        let previous = from
            .as_ref()
            .map(|route| (route.machine.id.clone(), route.client.connection_id()));
        self.fleet.notice = Some(format!("Loading projects on {}…", to.machine.name));
        self.fleet.switching = Some(run(
            cx,
            routes::retarget(from, to, self.draft.target.clone()),
            move |this, result, cx| {
                this.fleet.switching = None;
                match result {
                    Ok(target)
                        if this
                            .fleet
                            .route(&id)
                            .is_some_and(|route| route.client.connection_id() == pin)
                            && previous.is_none_or(|(name, source)| {
                                this.fleet
                                    .route(&name)
                                    .is_some_and(|r| r.client.connection_id() == source)
                            }) =>
                    {
                        this.move_draft(&id, target, cx);
                    }
                    Ok(_) => {
                        this.fleet.notice = Some("The destination machine disconnected.".into())
                    }
                    Err(error) => this.fleet.notice = Some(error.to_string()),
                }
            },
        ));
    }

    pub(crate) fn choose_project(
        &mut self,
        machine: &str,
        project: Selection,
        cx: &mut Context<Self>,
    ) {
        if self.configuration_locked() || self.draft.target.pane().is_some() {
            return;
        }
        if self.draft.machine == machine && self.routed() {
            self.select_project(Some(project), cx);
        } else {
            self.move_draft(machine, Target::Pending(project), cx);
        }
    }

    fn move_draft(&mut self, machine: &str, target: Target, cx: &mut Context<Self>) {
        let Some(route) = self.fleet.route(machine).cloned() else {
            return;
        };
        let Some(identity) = route.identity() else {
            return;
        };
        self.clear_sandbox(cx);
        self.fleet.notice = None;
        self.fleet.waiting = None;
        self.draft.destination = (machine != self.draft.owner).then_some(identity);
        self.draft.machine = machine.into();
        self.draft.identity = Default::default();
        self.draft.target = target;
        self.client = route.client;
        self.clear_destination_state(cx);
        self.save_draft(cx);
        self.reload(cx);
        self.refresh_machines(cx);
        cx.notify();
    }
}
