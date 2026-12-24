use super::{Chat, Navigation, Session, Workspace, sources::Source};
use desktop_core::navigation::{Pane, Project};
use std::{borrow::Cow, collections::HashMap};

pub(super) type Id<'a> = Cow<'a, str>;
type Unique<'a, T> = HashMap<Id<'a>, Option<&'a T>>;

pub(super) fn folded(id: &str) -> Id<'_> {
    if id.bytes().any(|b| b.is_ascii_uppercase()) {
        Cow::Owned(id.to_ascii_lowercase())
    } else {
        Cow::Borrowed(id)
    }
}

#[derive(Default)]
pub(super) struct Index<'a> {
    pub(super) sessions: Unique<'a, Session>,
    projects: Unique<'a, Project>,
    workspaces: Unique<'a, Workspace>,
    homes: Unique<'a, Workspace>,
    panes: Unique<'a, Pane>,
    first: HashMap<Id<'a>, &'a str>,
}

impl<'a> Index<'a> {
    pub(super) fn new(nav: &'a Navigation) -> Self {
        let mut index = Self {
            sessions: HashMap::with_capacity(nav.sessions.len()),
            projects: HashMap::with_capacity(nav.projects.len()),
            workspaces: HashMap::with_capacity(nav.workspaces.len()),
            ..Self::default()
        };
        for session in &nav.sessions {
            #[cfg(test)]
            super::tests::count(|cost| cost.sessions += 1);
            insert(&mut index.sessions, &session.id, session);
        }
        for project in &nav.projects {
            #[cfg(test)]
            super::tests::count(|cost| cost.projects += 1);
            insert(&mut index.projects, &project.id, project);
        }
        for ws in &nav.workspaces {
            #[cfg(test)]
            super::tests::count(|cost| cost.workspaces += 1);
            insert(&mut index.workspaces, &ws.id, ws);
            if let Some(main) = &ws.main_session_id {
                insert(&mut index.homes, main, ws);
            }
        }
        for pane in &nav.panes {
            #[cfg(test)]
            super::tests::count(|cost| cost.panes += 1);
            if let Some(id) = pane.session_id() {
                insert(&mut index.panes, id, pane);
                index.first.entry(folded(&pane.workspace_id)).or_insert(id);
            }
        }
        index
    }

    pub(super) fn chat(&self, source: Source<'a>, session: &'a Session) -> Option<Chat<'a>> {
        let server = source.0;
        if session.is_archived
            || session.id.trim().is_empty()
            || session.server_id.as_deref().is_some_and(|id| id != server)
        {
            return None;
        }
        let project = lookup(&self.projects, &folded(&session.project_id))?;
        let workspace = self.assignment(server, session)?;
        let first_pane = workspace
            .filter(|ws| ws.main_session_id.is_none())
            .and_then(|ws| self.first.get(folded(&ws.id).as_ref()).copied());
        Some(Chat {
            source,
            session,
            project,
            workspace,
            first_pane,
        })
    }

    fn assignment(&self, server: &str, session: &Session) -> Option<Option<&'a Workspace>> {
        let session_id = folded(&session.id);
        let pane = lookup(&self.panes, &session_id)?;
        if pane
            .and_then(|p| p.resource_server_id.as_deref())
            .is_some_and(|id| id != server)
        {
            return None;
        }
        let main = lookup(&self.homes, &session_id)?;
        let assignments = [
            session.workspace_id.as_deref(),
            pane.map(|p| p.workspace_id.as_str()),
            main.map(|ws| ws.id.as_str()),
        ];
        let mut ids = assignments.into_iter().flatten();
        let Some(id) = ids.next() else {
            return Some(None);
        };
        if id.trim().is_empty() || ids.any(|other| !other.eq_ignore_ascii_case(id)) {
            return None;
        }
        let ws = self
            .workspaces
            .get(folded(id).as_ref())
            .copied()
            .flatten()?;
        if ws.server_id != server || ws.is_archived {
            return None;
        }
        let assigned = session.workspace_id.is_some() || main.is_some();
        if assigned && !ws.project_id.eq_ignore_ascii_case(&session.project_id) {
            return None;
        }
        Some(Some(ws))
    }
}

fn insert<'a, T>(map: &mut Unique<'a, T>, id: &'a str, value: &'a T) {
    map.entry(folded(id))
        .and_modify(|entry| *entry = None)
        .or_insert(Some(value));
}

fn lookup<'a, T>(map: &Unique<'a, T>, folded_id: &str) -> Option<Option<&'a T>> {
    match map.get(folded_id) {
        Some(None) => None,
        Some(Some(value)) => Some(Some(*value)),
        None => Some(None),
    }
}
