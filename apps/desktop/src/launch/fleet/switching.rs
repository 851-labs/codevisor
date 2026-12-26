use super::{Launcher, Pending, Purpose, Route, Target, routes};
use crate::launch::{
    LaunchEvent,
    sandbox::{Choice, Plan},
};
use desktop_core::ConnectionId;
use desktop_machines::SandboxGroup;
use desktop_projects::{ProjectDirectory, Selection};
use desktop_ui::run;
use gpui::Context;

impl Launcher {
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

    pub(super) fn connect_machine(&mut self, pending: Pending, cx: &mut Context<Self>) {
        let Some(item) = self.fleet.catalog.machine(&pending.machine) else {
            return;
        };
        let device = pending.device.clone();
        self.fleet.notice = Some(format!("Connecting to {}…", item.name));
        self.fleet.waiting = Some(pending);
        cx.emit(LaunchEvent::Connect {
            device,
            sandbox: None,
        });
        cx.notify();
    }

    pub(in crate::launch) fn cancel_machine_switch(&mut self) {
        self.fleet.waiting = None;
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
                    && let Some(pending) = Pending::for_machine(item, Purpose::Switch)
                {
                    self.connect_machine(pending, cx);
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
        self.switch_to(to, None, cx);
    }

    pub(crate) fn choose_sandbox_group(&mut self, group: &SandboxGroup, cx: &mut Context<Self>) {
        if self.configuration_locked() || self.draft.target.pane().is_some() {
            self.fleet.notice =
                Some("Finish sending this draft before switching sandbox profiles.".into());
            cx.notify();
            return;
        }
        let Some(to) = self
            .fleet
            .route(&self.draft.owner)
            .filter(|route| {
                self.fleet.can_connect()
                    && group.owner == Some(route.client.connection_id())
                    && route.device.as_ref() == Some(&group.owner_device_id)
            })
            .cloned()
        else {
            self.fleet.notice =
                Some("Reconnect the sandbox owner before starting a new chat.".into());
            cx.notify();
            return;
        };
        self.fleet.waiting = None;
        self.switch_to(
            to,
            Some(Choice::from_group(group).plan(&self.fleet.channel, self.fleet.account.clone())),
            cx,
        );
    }

    fn switch_to(&mut self, to: Route, sandbox: Option<Plan>, cx: &mut Context<Self>) {
        let id = to.machine.id.clone();
        if to.client.connection_id() == self.client.connection_id() && self.routed() {
            self.clear_sandbox(cx);
            if sandbox.is_some() {
                self.draft.sandbox = sandbox;
                self.refresh_machines(cx);
            }
            self.send_error = None;
            self.remember_destination(cx);
            cx.notify();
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
                        this.move_draft(&id, target, sandbox, cx);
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
        mut project: Selection,
        confirmed: Option<(ConnectionId, ProjectDirectory)>,
        cx: &mut Context<Self>,
    ) {
        if self.configuration_locked() || self.draft.target.pane().is_some() {
            return;
        }
        let current = self.draft.machine == machine && self.routed();
        let directory = match confirmed {
            Some((connection, directory)) => {
                let client = if current {
                    &self.client
                } else if let Some(route) = self.fleet.route(machine) {
                    &route.client
                } else {
                    return;
                };
                if client.connection_id() != connection || client.is_runner() {
                    return;
                }
                Some(directory)
            }
            None => None,
        };
        if current {
            self.clear_sandbox(cx);
            if self.client.is_runner() {
                project.new_worktree = false;
            }
            self.menu = None;
            self.apply_target(self.draft.target.activated(project, directory), cx);
            self.remember_destination(cx);
            self.save_draft(cx);
            cx.notify();
        } else {
            self.move_draft(machine, Target::resolved(project, directory), None, cx);
        }
    }

    fn move_draft(
        &mut self,
        machine: &str,
        target: Target,
        sandbox: Option<Plan>,
        cx: &mut Context<Self>,
    ) {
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
        self.draft.sandbox = sandbox;
        self.draft.identity = Default::default();
        self.draft.target = target;
        self.draft.machine_changed();
        self.client = route.client;
        self.remember_destination(cx);
        self.clear_destination_state(cx);
        self.save_draft(cx);
        self.reload(cx);
        self.refresh_machines(cx);
        cx.notify();
    }
}
