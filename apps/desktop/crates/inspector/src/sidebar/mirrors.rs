mod removal;
#[cfg(test)]
mod tests;
mod view;

use super::{
    Inspector, Tab,
    clients::Scope,
    data::{Items, Target},
};
use crate::paths;
use desktop_core::segment;
use gpui::Context;
use serde::Deserialize;

const LOADING: &str = "Mirrors";
const REMOVAL: &str = "Remove Files";
const CHANGED: &str = "The mirror changed. Review it again before removing files.";

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Mirror {
    workspace_id: String,
    machine: Target,
    state: MirrorState,
    path: Option<String>,
    error: Option<String>,
    last_synced_at: Option<String>,
    #[serde(default)]
    pending_changes: bool,
    #[serde(default)]
    skipped: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum MirrorState {
    Syncing,
    Synced,
    Failed,
    #[serde(other)]
    Unknown,
}

impl Mirror {
    fn status(&self) -> &'static str {
        match self.state {
            MirrorState::Syncing => "Syncing…",
            MirrorState::Synced if self.pending_changes => "Changes pending",
            MirrorState::Synced if !self.skipped.is_empty() => "Files skipped",
            MirrorState::Synced => "Up to date",
            MirrorState::Failed => "Sync failed",
            MirrorState::Unknown => "Status unavailable",
        }
    }

    fn help(&self) -> String {
        let mut lines = vec![self.copy_path().unwrap_or(&self.machine.name).to_owned()];
        if self.state == MirrorState::Failed
            && let Some(reason) = self.error.as_deref().filter(|s| !s.trim().is_empty())
        {
            lines.push(reason.chars().take(240).collect());
        }
        if !self.skipped.is_empty() {
            lines.push(match self.skipped.len() {
                1 => "Skipped 1 file".into(),
                count => format!("Skipped {count} files"),
            });
            lines.extend(
                self.skipped
                    .iter()
                    .take(3)
                    .map(|name| name.chars().take(96).collect()),
            );
        }
        lines.join("\n")
    }

    fn copy_path(&self) -> Option<&str> {
        self.path
            .as_deref()
            .filter(|s| !s.trim().is_empty() && !s.contains(char::is_control))
    }

    fn matches(&self, workspace: &str, latest: &Self) -> bool {
        self.workspace_id == workspace
            && component(workspace)
            && component(&self.machine.machine_id)
            && !self.machine.name.trim().is_empty()
            && !self.machine.name.contains(char::is_control)
            && self.state != MirrorState::Unknown
            && self.workspace_id == latest.workspace_id
            && self.machine == latest.machine
            && self.state == latest.state
            && self.path == latest.path
            && self.last_synced_at == latest.last_synced_at
            && self.error == latest.error
            && self.skipped == latest.skipped
    }

    fn listed(&self, workspace: &str, items: &[Self]) -> bool {
        let mut candidates = items.iter().filter(|other| {
            other
                .machine
                .machine_id
                .eq_ignore_ascii_case(&self.machine.machine_id)
        });
        candidates
            .next()
            .is_some_and(|item| self.matches(workspace, item))
            && candidates.next().is_none()
    }

    fn url(&self) -> String {
        paths::workspace(
            &self.workspace_id,
            &format!("mirrors/{}", segment(&self.machine.machine_id)),
        )
    }
}

fn component(id: &str) -> bool {
    !matches!(id, "" | "." | "..")
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b':'))
}

impl Inspector {
    pub(super) fn removing_mirror(&self) -> bool {
        self.loading.contains_key(REMOVAL)
    }

    pub(super) fn load_mirrors(&mut self, cx: &mut Context<Self>) {
        if self.tab != Tab::Info
            || self.clients.workspace.is_runner()
            || self.workspace_id.is_empty()
        {
            return;
        }
        let path = paths::workspace(&self.workspace_id, "mirrors");
        self.request(
            Scope::Workspace,
            LOADING,
            cx,
            move |client| async move { client.get::<Items<Mirror>>(&path).await },
            |this, result, _| {
                this.data.mirrors = result
                    .items
                    .into_iter()
                    .filter(|m| m.workspace_id == this.workspace_id)
                    .collect();
            },
        );
    }
}
