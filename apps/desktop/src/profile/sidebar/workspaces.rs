mod records;
#[cfg(test)]
mod tests;

use super::projects::{Fleet, Scope};
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Workspace},
};
use records::Archived;
pub(crate) use records::Row;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::Arc};

const MAX_ROWS: usize = 256;
const MAX_ARCHIVES: usize = 64;
const MAX_MACHINES: usize = 16;

#[derive(Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<List>")]
pub(crate) struct Index(Arc<Vec<Arc<List>>>);

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
struct List {
    scope: Scope,
    rows: Vec<Row>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    archives: Vec<Archived>,
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct Offer {
    list: Arc<List>,
    pub machine: String,
    pub connectable: bool,
}

#[derive(Clone)]
pub(crate) struct Request {
    list: Arc<List>,
    position: Position,
}

#[derive(Clone, Copy)]
enum Position {
    Active(usize),
    Archived(usize),
}

fn valid_id(value: &str) -> bool {
    !value.trim().is_empty() && value.len() <= 128 && !value.contains(char::is_control)
}

fn label(value: &str) -> String {
    value
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(100)
        .collect()
}

impl TryFrom<Vec<List>> for Index {
    type Error = &'static str;

    fn try_from(lists: Vec<List>) -> Result<Self, Self::Error> {
        if lists.len() > MAX_MACHINES
            || lists.iter().enumerate().any(|(i, list)| {
                let owner = list.scope.owner();
                owner.device().is_none_or(|device| !valid_id(device))
                    || !valid_id(&owner.server)
                    || owner.instance().is_none_or(|id| !valid_id(id))
                    || lists[..i]
                        .iter()
                        .any(|prev| prev.scope.overlaps(&list.scope))
                    || !list.valid_rows()
            })
        {
            return Err("Invalid workspace search index");
        }
        Ok(Self(Arc::new(lists.into_iter().map(Arc::new).collect())))
    }
}

impl List {
    fn machine<'a>(&self, fleet: &Fleet<'a>) -> Option<&'a str> {
        let owner = self.scope.owner();
        let device = owner.device()?;
        let labels = &fleet.access.labels;
        if labels.iter().any(|(id, label)| {
            id != device
                && label
                    .server
                    .as_deref()
                    .is_some_and(|server| server.eq_ignore_ascii_case(&owner.server))
        }) {
            return None;
        }
        Some(&labels.get(device)?.name)
    }
}

impl Index {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    fn remove(&mut self, predicate: impl Fn(&Scope) -> bool) {
        if self.0.iter().any(|item| predicate(&item.scope)) {
            Arc::make_mut(&mut self.0).retain(|item| !predicate(&item.scope));
        }
    }

    pub fn forget(&mut self, device: &str) {
        self.remove(|scope| scope.owner().device() == Some(device));
    }

    pub fn reconcile(&mut self, fleet: &Fleet) {
        self.remove(|scope| {
            let Some(device) = scope.owner().device() else {
                return true;
            };
            fleet.revoked(scope)
                || !fleet.access.verified_keys.contains_key(device)
                || fleet.access.local_device_id.as_deref() == Some(device)
                || fleet
                    .access
                    .labels
                    .get(device)
                    .and_then(|l| l.server.as_deref())
                    .is_some_and(|server| server != scope.owner().server)
        });
    }

    pub fn observe(
        &mut self,
        fleet: &Fleet,
        connection: ConnectionId,
        nav: &Navigation,
        visible: impl Fn(&Workspace) -> bool,
    ) {
        let Some(scope) = fleet
            .host(connection)
            .filter(|s| s.owner().device().is_some())
        else {
            return;
        };
        let next = List::collect(scope, nav, visible);
        if self.0.iter().any(|list| **list == next) {
            return;
        }
        self.remove(|other| scope.overlaps(other));
        if !next.empty() {
            let lists = Arc::make_mut(&mut self.0);
            lists.insert(0, Arc::new(next));
            lists.truncate(MAX_MACHINES);
        }
    }

    pub fn offers(&self, fleet: &Fleet) -> Vec<Offer> {
        self.0
            .iter()
            .filter_map(|list| {
                let device = list.scope.owner().device()?;
                let machine = label(list.machine(fleet)?);
                if machine.is_empty() || !fleet.offline(&list.scope) {
                    return None;
                }
                Some(Offer {
                    list: list.clone(),
                    machine,
                    connectable: fleet.access.connectable.contains(device),
                })
            })
            .collect()
    }
}

impl Offer {
    pub fn status(&self) -> &'static str {
        if self.connectable {
            "Reconnect"
        } else {
            "Offline"
        }
    }

    pub fn owner(&self) -> &super::Owner {
        self.list.scope.owner()
    }

    pub fn rows(&self) -> &[Row] {
        &self.list.rows
    }

    pub fn repositories<'a>(
        &self,
        registry: &'a super::projects::Registry,
    ) -> HashMap<&'a str, &'a str> {
        registry
            .projects(&self.list.scope)
            .iter()
            .filter(|project| !project.repository.trim().is_empty())
            .map(|project| (project.id.as_str(), project.repository.as_str()))
            .collect()
    }

    pub fn requests(&self) -> impl Iterator<Item = Request> + '_ {
        (0..self.list.rows.len()).map(|index| Request {
            list: self.list.clone(),
            position: Position::Active(index),
        })
    }

    pub fn archives(&self) -> impl Iterator<Item = (&str, &str, Request)> + '_ {
        self.list.archives.iter().enumerate().map(|(index, entry)| {
            let time = entry.at.as_deref().unwrap_or(&entry.row.created);
            let request = Request {
                list: self.list.clone(),
                position: Position::Archived(index),
            };
            (entry.row.id.as_str(), time, request)
        })
    }

    pub fn contains(&self, request: &Request) -> bool {
        Arc::ptr_eq(&self.list, &request.list)
    }
}

impl Request {
    pub fn same_workspace(&self, other: &Self) -> bool {
        self.list.scope == other.list.scope
            && self.row().same_workspace(other.row())
            && self.archive().map(|a| (&a.at, &a.main)) == other.archive().map(|a| (&a.at, &a.main))
    }

    fn archive(&self) -> Option<&Archived> {
        match self.position {
            Position::Archived(index) => Some(&self.list.archives[index]),
            Position::Active(_) => None,
        }
    }

    pub fn archived(&self) -> bool {
        self.archive().is_some()
    }

    pub fn row(&self) -> &Row {
        match self.position {
            Position::Active(index) => &self.list.rows[index],
            Position::Archived(index) => &self.list.archives[index].row,
        }
    }

    pub fn device(&self) -> &str {
        self.list
            .scope
            .owner()
            .device()
            .expect("Only relayed workspaces are offered")
    }

    pub fn allowed(&self, fleet: &Fleet) -> bool {
        fleet.allows(&self.list.scope) && self.list.machine(fleet).is_some()
    }

    pub fn verified_on(&self, fleet: &Fleet, connection: ConnectionId) -> bool {
        fleet.host(connection) == Some(&self.list.scope) && self.list.machine(fleet).is_some()
    }
}
