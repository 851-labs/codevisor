use super::{List, MAX_ARCHIVES, MAX_ROWS, Request, Scope, label, valid_id};
use desktop_core::navigation::{Navigation, Project, Workspace};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Row {
    pub id: String,
    pub project: String,
    pub(super) created: String,
    pub title: String,
    pub project_name: String,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Archived {
    pub row: Row,
    pub at: Option<String>,
    pub main: Option<String>,
}

impl Archived {
    fn valid(&self) -> bool {
        self.at.as_deref().is_none_or(valid_id) && self.main.as_deref().is_none_or(valid_id)
    }
}

fn candidates<'a>(
    server: &'a str,
    nav: &'a Navigation,
    visible: impl Fn(&Workspace) -> bool + 'a,
) -> impl Iterator<Item = (&'a Workspace, &'a Project)> {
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
    nav.workspaces.iter().filter_map(move |ws| {
        if ws.server_id != server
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
        Some((ws, project))
    })
}

impl List {
    pub(super) fn collect(
        scope: &Scope,
        nav: &Navigation,
        visible: impl Fn(&Workspace) -> bool,
    ) -> Self {
        let mut rows = Vec::new();
        let mut past = Vec::new();
        for (ws, project) in candidates(&scope.owner().server, nav, visible) {
            if ws.is_archived {
                if ws.archived_at.as_deref().is_none_or(valid_id)
                    && ws.main_session_id.as_deref().is_none_or(valid_id)
                {
                    past.push((ws, project));
                }
            } else if rows.len() < MAX_ROWS {
                rows.push(Row::new(ws, project));
            }
        }
        past.sort_by_cached_key(|(ws, _)| ws.archive_sort_key());
        let archives = past
            .into_iter()
            .take(MAX_ARCHIVES)
            .map(|(ws, project)| Archived {
                row: Row::new(ws, project),
                at: ws.archived_at.clone(),
                main: ws.main_session_id.clone(),
            })
            .collect();
        Self {
            scope: scope.clone(),
            rows,
            archives,
        }
    }

    pub(super) fn empty(&self) -> bool {
        self.rows.is_empty() && self.archives.is_empty()
    }

    pub(super) fn valid_rows(&self) -> bool {
        let mut ids = HashSet::new();
        !self.empty()
            && self.rows.len() <= MAX_ROWS
            && self.archives.len() <= MAX_ARCHIVES
            && self.archives.iter().all(Archived::valid)
            && self
                .rows
                .iter()
                .chain(self.archives.iter().map(|archive| &archive.row))
                .all(|row| row.valid() && ids.insert(row.id.to_ascii_lowercase()))
    }
}

impl Request {
    pub fn matches(&self, nav: &Navigation, visible: impl Fn(&Workspace) -> bool) -> bool {
        let expected = self.row();
        candidates(&self.list.scope.owner().server, nav, |ws| {
            ws.id == expected.id && visible(ws)
        })
        .any(|(ws, _)| {
            ws.project_id == expected.project
                && ws.created_at == expected.created
                && match self.archive() {
                    None => !ws.is_archived,
                    Some(entry) => {
                        ws.is_archived
                            && entry.at == ws.archived_at
                            && entry.main == ws.main_session_id
                    }
                }
        })
    }
}

impl Row {
    fn new(ws: &Workspace, project: &Project) -> Self {
        let title = label(&ws.name);
        Self {
            id: ws.id.clone(),
            project: project.id.clone(),
            created: ws.created_at.clone(),
            title: if title.is_empty() {
                "Workspace".into()
            } else {
                title
            },
            project_name: label(&project.name),
        }
    }

    fn valid(&self) -> bool {
        [&self.id, &self.project, &self.created]
            .into_iter()
            .all(|id| valid_id(id))
            && !self.title.trim().is_empty()
            && [&self.title, &self.project_name].into_iter().all(|s| {
                s.len() <= 400 && s.chars().count() <= 100 && !s.contains(char::is_control)
            })
    }

    pub(super) fn same_workspace(&self, other: &Self) -> bool {
        self.id == other.id && self.project == other.project && self.created == other.created
    }
}
