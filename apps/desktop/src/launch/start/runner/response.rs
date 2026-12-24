use super::{Binding, Identity, history::Transcript, valid_uuid};
use anyhow::{Context, Result, ensure};
use desktop_core::{
    Client,
    navigation::{Pane, Project, Session, Workspace},
};
use serde::{Deserialize, de::IgnoredAny};
use std::collections::BTreeMap;

#[derive(Deserialize)]
pub(super) struct Opened {
    session: RunnerSession,
    runtime: Runtime,
    pub(super) transcript: Transcript,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RunnerSession {
    #[serde(flatten)]
    summary: Session,
    origin: String,
    #[serde(default)]
    config_selections: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct Runtime {
    #[serde(rename = "sessionId")]
    session_id: String,
    #[serde(rename = "configOptions")]
    _config_options: Vec<IgnoredAny>,
}

#[derive(Deserialize)]
pub(super) struct Navigation {
    projects: Vec<Project>,
    workspaces: Vec<Workspace>,
    sessions: Vec<RunnerSession>,
    panes: Vec<Pane>,
}

impl Opened {
    pub(super) fn workspace(&self, binding: &Binding, ids: &Identity) -> Result<&str> {
        let workspace = self.session.workspace(binding, ids)?;
        let agent = self
            .session
            .summary
            .agent_session_id
            .as_deref()
            .unwrap_or(&ids.session);
        ensure!(
            !agent.trim().is_empty() && self.runtime.session_id == agent,
            "The runner returned a different Codex session."
        );
        Ok(workspace)
    }
}

impl RunnerSession {
    fn workspace(&self, binding: &Binding, ids: &Identity) -> Result<&str> {
        let session = &self.summary;
        ensure!(
            session.id == ids.session
                && session.server_id.as_deref() == Some(binding.device.as_str())
                && session.project_id == binding.project
                && session.cwd.as_deref() == Some(binding.folder.as_str())
                && session.worktree_name.is_none()
                && !session.is_archived
                && !session.is_detached
                && self.origin == "codevisor",
            "The runner didn’t return the requested chat and checkout."
        );
        ensure!(
            session.harness_id == "codex" && self.config_selections == binding.settings,
            "The runner returned different Codex settings."
        );
        let workspace = session
            .workspace_id
            .as_deref()
            .filter(|id| valid_uuid(id))
            .context("The runner didn’t return a valid workspace.")?;
        ensure!(
            binding.workspace == workspace,
            "The chat moved to another workspace."
        );
        Ok(workspace)
    }
}

impl Navigation {
    pub(super) async fn load(
        client: &Client,
        binding: &Binding,
        ids: &Identity,
        workspace: &str,
    ) -> Result<Pane> {
        let mut navigation: Self = client.get("/v1/navigation").await?;
        if !navigation
            .sessions
            .iter()
            .any(|s| s.summary.id == ids.session)
        {
            navigation = client.get("/v1/navigation").await?;
        }
        navigation.pane(binding, ids, workspace)
    }

    pub(super) fn pane(&self, binding: &Binding, ids: &Identity, workspace: &str) -> Result<Pane> {
        binding.checkout(&self.projects)?;
        let [current] = self.workspaces.as_slice() else {
            anyhow::bail!("The sandbox workspace is unavailable. Retry to reconnect.");
        };
        ensure!(
            current.id == workspace
                && current.server_id == binding.device
                && current.project_id == binding.project
                && !current.is_archived
                && current.default_checkout_id.is_none()
                && current.root_directory.as_deref() == Some(binding.folder.as_str()),
            "The sandbox workspace doesn’t match this checkout."
        );
        let mut sessions = self
            .sessions
            .iter()
            .filter(|s| s.summary.id.eq_ignore_ascii_case(&ids.session));
        let session = sessions
            .next()
            .context("The runner hasn’t listed this chat yet. Retry to reconnect.")?;
        ensure!(
            sessions.next().is_none() && session.workspace(binding, ids)? == workspace,
            "The runner listed a different chat."
        );
        let mut panes = self.panes.iter().filter(|pane| {
            pane.session_id()
                .is_some_and(|id| id.eq_ignore_ascii_case(&ids.session))
        });
        let pane = panes
            .next()
            .context("The runner hasn’t listed this chat pane yet. Retry to reconnect.")?;
        ensure!(
            panes.next().is_none()
                && pane.session_id() == Some(ids.session.as_str())
                && pane.id == ids.session
                && pane.workspace_id == workspace
                && pane.resource_server_id.is_none()
                && pane.checkout_id.is_none(),
            "The runner returned a different chat pane."
        );
        Ok(pane.clone())
    }
}
