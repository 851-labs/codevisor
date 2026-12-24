use super::{Desk, Entry, PendingSnapshot};
use desktop_core::{ConnectionId, navigation::Navigation};
use gpui::App;
use uuid::Uuid;

#[cfg(test)]
mod tests;

#[derive(Clone, Debug)]
pub(in crate::desk) struct PendingRow {
    pub id: Uuid,
    pub owner: ConnectionId,
    pub server: String,
    pub workspace: Option<String>,
    pub project: Option<String>,
    pub project_name: Option<String>,
    pub title: String,
    pub status: &'static str,
    pub busy: bool,
    pub selected: bool,
}

fn matching_workspace(data: &PendingSnapshot, server: &str, nav: &Navigation) -> Option<String> {
    let session = data.session.as_deref()?;
    let workspace = nav.workspace(&data.workspace)?;
    if workspace.is_archived
        || workspace.server_id != server
        || data
            .project
            .as_ref()
            .is_some_and(|project| !workspace.project_id.eq_ignore_ascii_case(project))
        || !workspace
            .main_session_id
            .as_deref()?
            .eq_ignore_ascii_case(session)
    {
        return None;
    }
    if let Some(pane) = nav.panes_for(&workspace.id).find(|p| {
        p.session_id()
            .is_some_and(|id| id.eq_ignore_ascii_case(session))
    }) && pane
        .resource_server_id
        .as_deref()
        .is_some_and(|id| id != server)
    {
        return None;
    }
    Some(workspace.id.clone())
}

impl Entry {
    fn row(&self, source: &Desk, target: Option<&Desk>, selected: bool) -> PendingRow {
        let server = target.unwrap_or(source).machine_id();
        let workspace = target.and_then(|desk| matching_workspace(&self.data, server, &desk.nav));
        let project = target.and(self.data.project.clone());
        let project_name = target
            .and_then(|desk| desk.nav.project(project.as_deref()?))
            .map(|project| project.name.clone())
            .or_else(|| self.data.project_name.clone());
        PendingRow {
            id: self.id,
            owner: source.client.connection_id(),
            server: server.into(),
            workspace,
            project,
            project_name,
            title: self.data.title.clone(),
            busy: self.data.busy,
            selected,
            status: if target.is_none() && !self.data.busy {
                "Reconnect machine"
            } else {
                self.data.status
            },
        }
    }
}

impl Desk {
    pub(in crate::desk) fn pending_at(
        &self,
        workspace: &str,
        session: Option<&str>,
        cx: &App,
    ) -> Option<(ConnectionId, Uuid)> {
        let mut matches = self.sidebar_desks(cx).flat_map(|source| {
            source.launches.entries.iter().filter_map(move |entry| {
                if !entry.data.workspace.eq_ignore_ascii_case(workspace)
                    || session.is_some_and(|id| {
                        !entry
                            .data
                            .session
                            .as_deref()
                            .is_some_and(|saved| id.eq_ignore_ascii_case(saved))
                    })
                {
                    return None;
                }
                let scope_matches = match &entry.data.scope {
                    Some(scope) => *scope == self.owner.pending_scope(),
                    None => source.client.connection_id() == self.client.connection_id(),
                };
                if !scope_matches {
                    return None;
                }
                matching_workspace(&entry.data, self.machine_id(), &self.nav)?;
                Some((source.client.connection_id(), entry.id))
            })
        });
        let target = matches.next()?;
        matches.next().is_none().then_some(target)
    }

    pub(in crate::desk) fn pending_rows(&self, cx: &App) -> Vec<PendingRow> {
        let mut rows = Vec::new();
        for source in self.sidebar_desks(cx) {
            for entry in &source.launches.entries {
                let target = match &entry.data.scope {
                    None => Some(source),
                    Some(scope) => {
                        let mut targets = self
                            .sidebar_desks(cx)
                            .filter(|desk| desk.owner.pending_scope() == *scope);
                        targets.next().filter(|_| targets.next().is_none())
                    }
                };
                let selected = source.client.connection_id() == self.client.connection_id()
                    && self.selected_launch() == Some(entry.id);
                rows.push(entry.row(source, target, selected));
            }
        }
        rows
    }
}
