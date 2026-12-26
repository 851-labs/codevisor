mod events;
mod feed;
#[cfg(test)]
mod merge_tests;
mod notice;

use crate::navigation::{Machine, Navigation, Pane};
use serde::Deserialize;
use std::{collections::HashSet, fmt};

pub use feed::{Feed, subscribe, verified_navigation, verify_machine};
pub use notice::HarnessNotice;

#[derive(Debug)]
pub enum Update {
    Snapshot(Machine, Box<Navigation>),
    Machine(Machine),
    HarnessNotice(HarnessNotice),
    ArchiveRestoreIncomplete {
        workspace: String,
        project: String,
        created_at: String,
    },
    Delta(Box<Delta>),
    Catalog,
    HarnessSettings,
    UpdateRun,
    FirstRun,
    FeatureFlags,
    SandboxProfiles,
    SandboxRecords,
    Availability {
        channel: String,
        available: bool,
    },
    Mcp {
        id: Option<String>,
    },
    PluginSubscriptions {
        session_id: Option<String>,
    },
    Bots,
    BotSections,
    WorkspaceSections,
    Skills,
    Preferences,
    Settings,
    LegacySettings,
    Offline(String),
    IdentityMismatch,
}

#[derive(Debug, Deserialize)]
pub struct Delta {
    #[serde(flatten)]
    changes: Navigation,
    deleted: Vec<Deletion>,
    #[serde(skip)]
    complete: bool,
}

#[derive(Debug, Deserialize)]
struct Deletion {
    table: Table,
    id: String,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Table {
    Projects,
    Sessions,
    Workspaces,
    WorkspacePanes,
    Checkouts,
}

impl Navigation {
    pub fn active_imports(&self) -> HashSet<String> {
        self.imports_with_sessions(self.sessions.iter())
    }

    fn imports_with_sessions<'a>(
        &self,
        sessions: impl Iterator<Item = &'a crate::navigation::Session>,
    ) -> HashSet<String> {
        let mut missing = self
            .projects
            .iter()
            .filter(|p| p.origin.as_deref() == Some("imported"))
            .map(|p| p.id.to_ascii_lowercase())
            .collect::<HashSet<_>>();
        let mut active = HashSet::new();
        if !missing.is_empty() {
            for session in sessions {
                if let Some(id) = missing.take(&session.project_id.to_ascii_lowercase()) {
                    active.insert(id);
                    if missing.is_empty() {
                        break;
                    }
                }
            }
        }
        active
    }

    pub fn apply(&mut self, delta: Delta) {
        let Delta {
            changes,
            deleted,
            complete,
        } = delta;
        if changes.event_cursor <= self.event_cursor {
            return;
        }
        if complete {
            *self = changes;
            self.normalize();
            return;
        }
        self.event_cursor = changes.event_cursor;
        merge(
            &mut self.projects,
            changes.projects,
            &deleted,
            Table::Projects,
            |p| &p.id,
        );
        let reorder = !changes.workspaces.is_empty();
        merge(
            &mut self.workspaces,
            changes.workspaces,
            &deleted,
            Table::Workspaces,
            |w| &w.id,
        );
        if reorder {
            self.normalize_workspaces();
        }
        discard_replaced(
            &mut self.panes,
            &changes.panes,
            &deleted,
            Table::WorkspacePanes,
            |pane| &pane.id,
        );
        if !changes.panes.is_empty() {
            self.panes
                .extend(changes.panes.into_iter().filter(Pane::visible_in_workspace));
            self.sort_panes();
        }
        merge(
            &mut self.sessions,
            changes.sessions,
            &deleted,
            Table::Sessions,
            |s| &s.id,
        );
        merge(
            &mut self.checkouts,
            changes.checkouts,
            &deleted,
            Table::Checkouts,
            |c| &c.id,
        );
    }
}

fn merge<T>(
    rows: &mut Vec<T>,
    changes: Vec<T>,
    deleted: &[Deletion],
    table: Table,
    id: impl Fn(&T) -> &str,
) {
    discard_replaced(rows, &changes, deleted, table, id);
    rows.extend(changes);
}

fn discard_replaced<T>(
    rows: &mut Vec<T>,
    changes: &[T],
    deleted: &[Deletion],
    table: Table,
    id: impl Fn(&T) -> &str,
) {
    let mut keys = deleted
        .iter()
        .filter(|item| item.table == table)
        .map(|item| item.id.as_str())
        .chain(changes.iter().map(&id));
    let Some(first) = keys.next() else {
        return;
    };
    let Some(second) = keys.next() else {
        rows.retain(|row| id(row) != first);
        return;
    };
    let replaced: HashSet<_> = [first, second].into_iter().chain(keys).collect();
    rows.retain(|row| !replaced.contains(id(row)));
}

impl Delta {
    pub fn suspend_activity(&mut self) {
        self.changes.set_sandbox_suspended(true);
    }

    pub fn affects_project_list(&self, nav: &Navigation) -> bool {
        if self.affects_projects() {
            return true;
        }
        if self.sessions().is_empty() && !self.deleted.iter().any(|d| d.table == Table::Sessions)
            || !nav
                .projects
                .iter()
                .any(|p| p.origin.as_deref() == Some("imported"))
        {
            return false;
        }
        if let Some(next) = self.single_session_update()
            && nav
                .session(&next.id)
                .is_some_and(|old| old.project_id == next.project_id)
        {
            return false;
        }
        let changed = self
            .deleted
            .iter()
            .filter(|d| d.table == Table::Sessions)
            .map(|d| d.id.as_str())
            .chain(self.sessions().iter().map(|s| s.id.as_str()))
            .collect::<HashSet<_>>();
        let unchanged = nav
            .sessions
            .iter()
            .filter(|s| !changed.contains(s.id.as_str()));
        nav.active_imports() != nav.imports_with_sessions(self.sessions().iter().chain(unchanged))
    }

    pub fn affects_workspace_search(&self, nav: &Navigation) -> bool {
        if self.complete
            || !self.changes.projects.is_empty()
            || !self.changes.workspaces.is_empty()
            || self.deleted.iter().any(|row| row.table != Table::Checkouts)
            || self.changes.panes.iter().any(|pane| {
                pane.session_id().is_some()
                    || nav
                        .pane(&pane.id)
                        .and_then(|old| old.session_id())
                        .is_some()
            })
        {
            return true;
        }
        let [next] = self.sessions() else {
            return !self.sessions().is_empty();
        };
        nav.session(&next.id).is_none_or(|old| {
            old.id != next.id
                || old.workspace_id != next.workspace_id
                || old.created_at != next.created_at
                || old.created_by_agent_id != next.created_by_agent_id
                || old.created_by_agent_machine_id != next.created_by_agent_machine_id
                || old.forked_from_agent_id != next.forked_from_agent_id
                || old.forked_from_agent_machine_id != next.forked_from_agent_machine_id
                || old.is_detached != next.is_detached
        })
    }

    pub fn affects_projects(&self) -> bool {
        self.complete
            || !self.changes.projects.is_empty()
            || self.deleted.iter().any(|row| row.table == Table::Projects)
    }

    pub fn sessions_only(&self) -> bool {
        !self.complete
            && self.changes.projects.is_empty()
            && self.changes.workspaces.is_empty()
            && self.changes.panes.is_empty()
            && self.changes.checkouts.is_empty()
            && self.deleted.iter().all(|row| row.table == Table::Sessions)
    }

    pub fn single_session_update(&self) -> Option<&crate::navigation::Session> {
        let [row] = self.sessions() else {
            return None;
        };
        (self.sessions_only() && self.deleted.is_empty()).then_some(row)
    }

    pub fn cursor(&self) -> u64 {
        self.changes.event_cursor
    }

    pub fn workspace_archive_state(&self, id: &str) -> Option<bool> {
        self.changes
            .workspaces
            .iter()
            .find(|ws| ws.id.eq_ignore_ascii_case(id))
            .map(|ws| ws.is_archived)
    }

    pub fn affects_bot_navigation(&self) -> bool {
        self.complete
            || !self.changes.projects.is_empty()
            || !self.changes.sessions.is_empty()
            || !self.changes.workspaces.is_empty()
            || self.deleted.iter().any(|row| {
                matches!(
                    row.table,
                    Table::Sessions | Table::Workspaces | Table::Projects
                )
            })
    }

    pub fn sessions(&self) -> &[crate::navigation::Session] {
        &self.changes.sessions
    }
}

pub(crate) fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.trim() == id && !id.contains(char::is_control)
}

#[derive(Debug)]
pub(crate) struct IdentityMismatch;

impl fmt::Display for IdentityMismatch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("The server at this address changed. Connect again to review it.")
    }
}

impl std::error::Error for IdentityMismatch {}

pub fn is_identity_mismatch(error: &anyhow::Error) -> bool {
    error.is::<IdentityMismatch>()
}

#[cfg(test)]
mod mismatch_tests {
    use super::*;

    #[test]
    fn mismatch_keeps_its_type_through_context_and_excludes_transport_errors() {
        assert!(is_identity_mismatch(
            &anyhow::Error::new(IdentityMismatch).context("identifying server")
        ));
        assert!(!is_identity_mismatch(&anyhow::anyhow!(
            IdentityMismatch.to_string()
        )));
    }
}
