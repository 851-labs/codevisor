#[cfg(test)]
mod tests;
use super::projects::{Fleet, Scope};
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Workspace},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

const MAX_ROWS: usize = 256;
const MAX_MACHINES: usize = 16;

#[derive(Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "Vec<List>")]
pub(crate) struct Index(Arc<Vec<Arc<List>>>);

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
struct List {
    scope: Scope,
    rows: Vec<Row>,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Row {
    pub id: String,
    pub project: String,
    created: String,
    pub title: String,
    pub project_name: String,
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
    index: usize,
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

fn rows(server: &str, nav: &Navigation, visible: impl Fn(&Workspace) -> bool) -> Vec<Row> {
    let mut projects = HashMap::new();
    for project in &nav.projects {
        projects
            .entry(project.id.to_ascii_lowercase())
            .and_modify(|p| *p = None)
            .or_insert(Some(project));
    }
    let mut known = HashSet::new();
    let mut duplicates = HashSet::new();
    for ws in &nav.workspaces {
        let id = ws.id.to_ascii_lowercase();
        if !known.insert(id.clone()) {
            duplicates.insert(id);
        }
    }
    nav.workspaces
        .iter()
        .filter_map(|ws| {
            if ws.server_id != server
                || ws.is_archived
                || !visible(ws)
                || ![&ws.id, &ws.project_id, &ws.created_at]
                    .into_iter()
                    .all(|id| valid_id(id))
                || duplicates.contains(&ws.id.to_ascii_lowercase())
            {
                return None;
            }
            let project = projects
                .get(&ws.project_id.to_ascii_lowercase())
                .copied()
                .flatten()?;
            if project.is_bot || project.id != ws.project_id {
                return None;
            }
            let title = label(&ws.name);
            Some(Row {
                id: ws.id.clone(),
                project: project.id.clone(),
                created: ws.created_at.clone(),
                title: if title.is_empty() {
                    "Workspace".into()
                } else {
                    title
                },
                project_name: label(&project.name),
            })
        })
        .take(MAX_ROWS)
        .collect()
}

impl TryFrom<Vec<List>> for Index {
    type Error = &'static str;

    fn try_from(lists: Vec<List>) -> Result<Self, Self::Error> {
        if lists.len() > MAX_MACHINES
            || lists.iter().enumerate().any(|(i, list)| {
                let owner = list.scope.owner();
                let mut ids = HashSet::new();
                owner.device().is_none_or(|device| !valid_id(device))
                    || !valid_id(&owner.server)
                    || owner.instance().is_none_or(|id| !valid_id(id))
                    || lists[..i]
                        .iter()
                        .any(|prev| prev.scope.overlaps(&list.scope))
                    || list.rows.len() > MAX_ROWS
                    || list.rows.is_empty()
                    || list
                        .rows
                        .iter()
                        .any(|row| !row.valid() || !ids.insert(row.id.to_ascii_lowercase()))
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
        let rows = rows(&scope.owner().server, nav, visible);
        if self
            .0
            .iter()
            .any(|list| &list.scope == scope && list.rows == rows)
        {
            return;
        }
        self.remove(|other| scope.overlaps(other));
        if !rows.is_empty() {
            let lists = Arc::make_mut(&mut self.0);
            lists.insert(
                0,
                Arc::new(List {
                    scope: scope.clone(),
                    rows,
                }),
            );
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
            index,
        })
    }

    pub fn contains(&self, request: &Request) -> bool {
        Arc::ptr_eq(&self.list, &request.list)
    }
}

impl Request {
    pub fn same_workspace(&self, other: &Self) -> bool {
        self.list.scope == other.list.scope && self.row().same_workspace(other.row())
    }

    pub fn row(&self) -> &Row {
        &self.list.rows[self.index]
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

    pub fn matches(&self, nav: &Navigation, visible: impl Fn(&Workspace) -> bool) -> bool {
        let expected = self.row();
        rows(&self.list.scope.owner().server, nav, |ws| {
            ws.id == expected.id && visible(ws)
        })
        .iter()
        .any(|ws| ws.same_workspace(expected))
    }
}

impl Row {
    fn valid(&self) -> bool {
        [&self.id, &self.project, &self.created]
            .into_iter()
            .all(|id| valid_id(id))
            && !self.title.trim().is_empty()
            && [&self.title, &self.project_name].into_iter().all(|s| {
                s.len() <= 400 && s.chars().count() <= 100 && !s.contains(char::is_control)
            })
    }

    fn same_workspace(&self, other: &Self) -> bool {
        self.id == other.id && self.project == other.project && self.created == other.created
    }
}
