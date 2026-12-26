mod overview;
#[cfg(test)]
mod tests;

use super::{Owner, Route};
use desktop_account::MachineAccess;
use desktop_core::{ConnectionId, navigation::DefaultChange};
use desktop_projects::defaults::{Checkout, Decision, Endpoint, Inventory};
use desktop_ui::project_defaults::{Edit, Member};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use uuid::Uuid;

#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct Registry {
    machines: Arc<Vec<Machine>>,
    pending: Arc<Vec<Update>>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
struct Machine {
    scope: Scope,
    #[serde(flatten)]
    inventory: Inventory,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct Scope {
    account: String,
    device: String,
    owner: Owner,
    pin: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
struct Registration {
    host: Scope,
    project: Checkout,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
struct Update {
    id: Uuid,
    from: Registration,
    to: Registration,
    change: DefaultChange,
    conflict: bool,
}

pub(crate) struct Fleet<'a> {
    pub account: &'a str,
    pub access: &'a MachineAccess,
    pub online: Vec<(Scope, Endpoint)>,
}

pub(crate) struct Job {
    pub id: Uuid,
    pub source: Endpoint,
    pub from: Checkout,
    pub target: Endpoint,
    pub to: Checkout,
    pub change: DefaultChange,
}

impl Scope {
    pub fn verified(
        account: &str,
        owner: &Owner,
        device: &str,
        access: &MachineAccess,
    ) -> Option<Self> {
        if account.is_empty()
            || owner.server.is_empty()
            || owner.instance().is_none()
            || device.is_empty()
            || owner.runner.is_some()
            || access
                .labels
                .get(device)
                .and_then(|label| label.server.as_deref())
                .is_some_and(|server| server != owner.server)
            || access.changed_keys.contains(device)
            || access.sandboxes.contains_key(device)
        {
            return None;
        }
        let pin = match &owner.route {
            Route::Development if access.local_device_id.as_deref() == Some(device) => None,
            Route::Relay {
                account: bound,
                device: id,
            } if bound == account
                && id == device
                && access.local_device_id.as_deref() != Some(device) =>
            {
                Some(
                    access
                        .verified_keys
                        .get(device)
                        .filter(|pin| !pin.is_empty())?
                        .clone(),
                )
            }
            _ => return None,
        };
        Some(Self {
            account: account.into(),
            owner: owner.clone(),
            device: device.into(),
            pin,
        })
    }

    pub(crate) fn owner(&self) -> &Owner {
        &self.owner
    }

    pub(super) fn overlaps(&self, other: &Self) -> bool {
        self.device == other.device
            || self.owner.server.eq_ignore_ascii_case(&other.owner.server)
            || self
                .owner
                .instance()
                .zip(other.owner.instance())
                .is_some_and(|(a, b)| a.eq_ignore_ascii_case(b))
    }
}

impl Fleet<'_> {
    pub(super) fn revoked(&self, host: &Scope) -> bool {
        host.account != self.account
            || self.access.changed_keys.contains(&host.device)
            || self.access.sandboxes.contains_key(&host.device)
            || self
                .access
                .verified_keys
                .get(&host.device)
                .is_some_and(|key| host.pin.as_ref() != Some(key))
            || self
                .online
                .iter()
                .any(|(connected, _)| connected != host && connected.overlaps(host))
    }

    pub(super) fn allows(&self, host: &Scope) -> bool {
        Scope::verified(self.account, &host.owner, &host.device, self.access).as_ref() == Some(host)
            && !self
                .online
                .iter()
                .any(|(other, _)| other != host && other.overlaps(host))
    }

    fn endpoint(&self, host: &Scope) -> Option<&Endpoint> {
        let mut matching = self.online.iter().filter(|(scope, _)| scope == host);
        let (_, endpoint) = matching.next()?;
        (matching.next().is_none() && self.allows(host)).then_some(endpoint)
    }

    pub(super) fn offline(&self, host: &Scope) -> bool {
        self.allows(host) && !self.online.iter().any(|(scope, _)| scope == host)
    }

    pub(super) fn host(&self, connection: ConnectionId) -> Option<&Scope> {
        let (scope, _) = self
            .online
            .iter()
            .find(|(_, (_, client))| client.connection_id() == connection)?;
        self.endpoint(scope)?;
        Some(scope)
    }
}

impl Registry {
    pub(super) fn projects(&self, scope: &Scope) -> &[Checkout] {
        self.machines
            .iter()
            .find(|m| &m.scope == scope)
            .map_or(&[], |m| m.inventory.projects.as_slice())
    }

    pub fn is_empty(&self) -> bool {
        self.machines.is_empty() && self.pending.is_empty()
    }

    pub fn forget(&mut self, device: &str) {
        self.prune(|scope| scope.device == device);
    }

    fn prune(&mut self, remove: impl Fn(&Scope) -> bool) {
        if self.machines.iter().any(|m| remove(&m.scope)) {
            Arc::make_mut(&mut self.machines).retain(|m| !remove(&m.scope));
        }
        self.discard(|job| remove(&job.from.host) || remove(&job.to.host));
    }

    fn discard(&mut self, remove: impl Fn(&Update) -> bool) {
        if self.pending.iter().any(&remove) {
            Arc::make_mut(&mut self.pending).retain(|job| !remove(job));
        }
    }

    pub fn reconcile(&mut self, fleet: &Fleet) {
        self.prune(|host| fleet.revoked(host));
    }

    pub fn observe(&mut self, fleet: &Fleet, connection: ConnectionId, inventory: Inventory) {
        let Some(host) = fleet.host(connection) else {
            return;
        };
        let index = self
            .machines
            .iter()
            .position(|machine| &machine.scope == host);
        if index.is_some_and(|i| self.machines[i].inventory == inventory) {
            return;
        }
        let new = Machine {
            scope: host.clone(),
            inventory,
        };
        match index {
            Some(i) => Arc::make_mut(&mut self.machines)[i] = new,
            None if !new.inventory.projects.is_empty() || !new.inventory.folders.is_empty() => {
                Arc::make_mut(&mut self.machines).push(new)
            }
            _ => {}
        }
    }

    fn member(&self, fleet: &Fleet, member: &Member) -> Option<Registration> {
        let scope = fleet.host(member.connection)?;
        let machine = self.machines.iter().find(|m| m.scope == *scope)?;
        let project = machine.inventory.projects.iter().find(|row| {
            row.repository == member.repository
                && row.id == member.project
                && row.path == member.path
                && row.folder == member.folder
        })?;
        Some(Registration {
            host: scope.clone(),
            project: project.clone(),
        })
    }

    pub fn edit(&mut self, fleet: &Fleet, edit: Edit) {
        match edit {
            Edit::Cancel(ids) => {
                self.discard(|job| ids.contains(&job.id.as_u128()) && fleet.allows(&job.from.host))
            }
            Edit::Saved { members, changes } => {
                let Some(confirmed) = members
                    .iter()
                    .map(|member| self.member(fleet, member))
                    .collect::<Option<Vec<_>>>()
                else {
                    return;
                };
                let Some(from) = confirmed.first() else {
                    return;
                };
                let repo = &from.project.repository;
                if confirmed.iter().any(|row| &row.project.repository != repo) {
                    return;
                }
                for change in changes {
                    self.discard(|job| {
                        &job.to.project.repository == repo
                            && std::mem::discriminant(&change)
                                == std::mem::discriminant(&job.change)
                    });
                    for machine in self
                        .machines
                        .iter()
                        .filter(|m| fleet.offline(&m.scope) && !from.host.overlaps(&m.scope))
                    {
                        for project in machine.inventory.projects.iter().filter(|project| {
                            &project.repository == repo
                                && project.review(project, &change) == Decision::Apply
                        }) {
                            Arc::make_mut(&mut self.pending).push(Update {
                                id: Uuid::new_v4(),
                                from: from.clone(),
                                to: Registration {
                                    host: machine.scope.clone(),
                                    project: project.clone(),
                                },
                                change: change.clone(),
                                conflict: false,
                            });
                        }
                    }
                }
            }
        }
    }

    pub fn jobs<'a>(&'a self, fleet: &'a Fleet) -> impl Iterator<Item = Job> + 'a {
        self.pending
            .iter()
            .filter(|update| !update.conflict)
            .filter_map(|update| {
                let source = fleet.endpoint(&update.from.host)?;
                let target = fleet.endpoint(&update.to.host)?;
                if update.from.host.overlaps(&update.to.host)
                    || update.from.project.repository != update.to.project.repository
                {
                    return None;
                }
                Some(Job {
                    id: update.id,
                    source: source.clone(),
                    from: update.from.project.clone(),
                    target: target.clone(),
                    to: update.to.project.clone(),
                    change: update.change.clone(),
                })
            })
    }

    pub fn complete(&mut self, id: Uuid, result: Decision) {
        match result {
            Decision::Done => self.discard(|job| job.id == id),
            Decision::Conflict => {
                if let Some(update) = Arc::make_mut(&mut self.pending)
                    .iter_mut()
                    .find(|update| update.id == id)
                {
                    update.conflict = true;
                }
            }
            Decision::Apply => {}
        }
    }
}
