use super::{Navigation, Project};
use crate::sync::IdentityMismatch;
use anyhow::{Context, Result, ensure};
use std::collections::HashSet;
use uuid::Uuid;

impl Project {
    pub fn runner_checkout<'a>(projects: &'a [Self], device: &str) -> Result<&'a Self> {
        let [project] = projects else {
            anyhow::bail!("The sandbox must have exactly one project.");
        };
        let [location] = &project.locations[..] else {
            anyhow::bail!("The sandbox must have exactly one checkout.");
        };
        ensure!(
            !project.is_bot
                && !project.is_scratch
                && Uuid::parse_str(&project.id).is_ok_and(|id| !id.is_nil())
                && !device.is_empty()
                && location.server_id == device,
            "The sandbox project is unavailable."
        );
        let path = &location.folder_path;
        ensure!(
            path.starts_with('/')
                && !path.contains(char::is_control)
                && !path
                    .split('/')
                    .any(|component| matches!(component, "." | "..")),
            "The sandbox returned an invalid project folder."
        );
        Ok(project)
    }
}

impl Navigation {
    pub(crate) fn validate_runner(&self, device: &str) -> Result<()> {
        let project = Project::runner_checkout(&self.projects, device).context(IdentityMismatch)?;
        ensure!(self.checkouts.is_empty(), IdentityMismatch);
        let [workspace] = &self.workspaces[..] else {
            ensure!(
                self.workspaces.is_empty() && self.sessions.is_empty() && self.panes.is_empty(),
                IdentityMismatch
            );
            return Ok(());
        };
        let directory = project.locations[0].folder_path.as_str();
        let main = self.sessions.first().context(IdentityMismatch)?;
        ensure!(
            workspace.server_id == device
                && Uuid::parse_str(&workspace.id).is_ok_and(|id| !id.is_nil())
                && workspace.project_id == project.id
                && workspace.main_session_id.as_deref() == Some(&main.id)
                && workspace.root_directory.as_deref() == Some(directory)
                && !workspace.is_archived
                && workspace.default_checkout_id.is_none()
                && self.sessions.len() == self.panes.len(),
            IdentityMismatch
        );
        let mut ids = HashSet::with_capacity(self.sessions.len());
        for session in &self.sessions {
            let id = Uuid::parse_str(&session.id).context(IdentityMismatch)?;
            ensure!(
                !id.is_nil()
                    && ids.insert(id)
                    && session.server_id.as_deref() == Some(device)
                    && session.workspace_id.as_deref() == Some(&workspace.id)
                    && session.project_id == project.id
                    && session.harness_id == "codex"
                    && session.cwd.as_deref().is_none_or(|cwd| cwd == directory),
                IdentityMismatch
            );
        }
        for pane in &self.panes {
            let id = Uuid::parse_str(&pane.id).context(IdentityMismatch)?;
            ensure!(
                ids.remove(&id)
                    && pane.workspace_id == workspace.id
                    && pane.session_id() == Some(&pane.id)
                    && pane.resource_server_id.is_none()
                    && pane.checkout_id.is_none(),
                IdentityMismatch
            );
        }
        Ok(())
    }
}
