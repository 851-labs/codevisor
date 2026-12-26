pub(super) mod proof;
use super::Shell;
use desktop_account::{MachineAccess, SandboxDevice};
use desktop_core::{Client, ConnectionId, navigation::Machine};
use desktop_machines::{CloudSession, SandboxGroup, SandboxGroups};
use gpui::{Context, Task, Window};
use std::{collections::HashMap, rc::Rc};

pub(super) type Endpoint = (Machine, Client, String);

#[derive(Default)]
pub(super) struct Catalog {
    scope: Option<Rc<Scope>>,
    loading: Option<Task<()>>,
    stale: bool,
    refresh: Option<Task<()>>,
}

struct Scope {
    cloud: CloudSession,
    registrations: HashMap<ConnectionId, Registration>,
}

#[derive(Eq, PartialEq)]
struct Registration {
    server: String,
    instance: Option<String>,
    device: String,
    sandbox: Option<SandboxDevice>,
}

impl Scope {
    fn new(cloud: &CloudSession, access: &MachineAccess, endpoints: &[Endpoint]) -> Option<Self> {
        let mut registrations = HashMap::new();
        for (machine, client, device) in endpoints {
            let registration = Registration {
                server: machine.id.clone(),
                instance: machine.machine_id.clone(),
                device: device.clone(),
                sandbox: access.sandboxes.get(device).cloned(),
            };
            if registrations
                .insert(client.connection_id(), registration)
                .is_some()
            {
                return None;
            }
        }
        registrations
            .values()
            .any(|registration| registration.sandbox.is_some())
            .then(|| Self {
                cloud: cloud.clone(),
                registrations,
            })
    }

    fn matches(&self, other: &Self) -> bool {
        self.cloud.same_session(&other.cloud) && self.registrations == other.registrations
    }

    fn approves(&self, guest: ConnectionId, group: &SandboxGroup) -> bool {
        self.approves_owner(guest, &group.provider, &group.owner_device_id, group.owner)
    }

    fn approves_owner(
        &self,
        guest: ConnectionId,
        provider: &str,
        owner_device: &str,
        owner: Option<ConnectionId>,
    ) -> bool {
        let Some(origin) = self
            .registrations
            .get(&guest)
            .and_then(|entry| entry.sandbox.as_ref())
        else {
            return false;
        };
        origin.provider == provider
            && origin.owner_device_id == owner_device
            && owner.is_none() == (owner_device == "codevisor-cloud")
            && owner.is_none_or(|owner| {
                self.registrations.get(&owner).is_some_and(|registration| {
                    registration.sandbox.is_none() && registration.device == origin.owner_device_id
                })
            })
    }
}

impl Shell {
    pub(in crate::shell) fn sandbox_records_changed(
        &mut self,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.machines.groups.refresh.is_some() || self.machines.refresh.is_some() {
            return;
        }
        self.machines.groups.refresh = Some(cx.spawn_in(w, async move |weak, cx| {
            cx.background_executor()
                .timer(std::time::Duration::from_millis(160))
                .await;
            let _ = cx.update(|w, cx| {
                let _ = weak.update(cx, |shell, cx| {
                    shell.machines.groups.refresh = None;
                    shell.machines.groups.stale = true;
                    shell.machines.bot_guests.invalidate();
                    let endpoints = shell.sandbox_endpoints(cx);
                    shell.configure_sandbox_groups(endpoints.clone(), w, cx);
                    shell.configure_guest_bots(endpoints, cx);
                });
            });
        }));
    }

    pub(in crate::shell) fn machines_changed(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.machines.refresh = Some(cx.spawn_in(w, async move |weak, cx| {
            cx.background_executor()
                .timer(std::time::Duration::from_millis(160))
                .await;
            let _ = cx.update(|w, cx| {
                let _ = weak.update(cx, |shell, cx| shell.reload_sandbox_profiles(w, cx));
            });
        }));
    }

    fn reload_sandbox_profiles(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.machines.refresh = None;
        self.machines.groups.stale = true;
        self.machines.archives.invalidate();
        self.machines.bot_guests.invalidate();
        self.configure_machines(w, cx);
        for server in &self.desks {
            if server.desk.read(cx).can_connect_draft() {
                server.desk.update(cx, |desk, cx| desk.machines_changed(cx));
            }
        }
    }

    pub(super) fn sandbox_endpoints(&self, cx: &gpui::App) -> Vec<Endpoint> {
        self.desks
            .iter()
            .filter_map(|server| {
                let desk = server.desk.read(cx);
                let client = desk.connected_client();
                let device = desk.approved_device()?;
                Some((desk.machine().clone(), client, device.to_owned()))
            })
            .collect()
    }

    pub(super) fn configure_sandbox_groups(
        &mut self,
        endpoints: Vec<Endpoint>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let scope = self
            .cloud
            .as_ref()
            .zip(self.machines.access.as_ref())
            .and_then(|(cloud, access)| Scope::new(&cloud.machines, access, &endpoints));
        let same = self
            .machines
            .groups
            .scope
            .as_ref()
            .zip(scope.as_ref())
            .is_some_and(|(old, new)| old.matches(new));
        if same && !self.machines.groups.stale {
            return;
        }
        self.machines.groups = Catalog::default();
        if !same {
            for server in &self.desks {
                server
                    .desk
                    .update(cx, |desk, cx| desk.set_sandbox_display(None, false, w, cx));
            }
        }
        let Some(scope) = scope.map(Rc::new) else {
            return;
        };
        self.machines.groups.scope = Some(scope.clone());
        self.machines.groups.loading = Some(desktop_ui::run_in(
            w,
            cx,
            SandboxGroups::load(scope.cloud.clone(), endpoints),
            move |shell, result, w, cx| {
                if !shell
                    .machines
                    .groups
                    .scope
                    .as_ref()
                    .is_some_and(|active| Rc::ptr_eq(active, &scope))
                {
                    return;
                }
                shell.machines.groups.loading = None;
                let Ok(groups) = result else {
                    shell.machines.groups.stale = true;
                    return;
                };
                for server in &shell.desks {
                    server.desk.update(cx, |desk, cx| {
                        let guest = desk.connected_client().connection_id();
                        let group = groups
                            .get(guest)
                            .filter(|group| scope.approves(guest, group));
                        let suspended = groups.suspended(guest).is_some_and(|entry| {
                            scope.approves_owner(
                                guest,
                                &entry.provider,
                                &entry.owner_device_id,
                                entry.owner,
                            )
                        });
                        desk.set_sandbox_display(group, suspended, w, cx);
                    });
                }
            },
        ));
    }
}
#[cfg(test)]
mod tests;
