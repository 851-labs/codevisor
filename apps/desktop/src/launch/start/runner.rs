mod history;
mod response;
#[cfg(test)]
mod tests;

use super::{Destination, Identity, Prepared, Progress, Start, Target, title};
use anyhow::{Context, Result, ensure};
use desktop_core::{
    navigation::{Pane, Project},
    segment,
};
use desktop_machines::CloudSession;
use response::{Navigation, Opened};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;

const INITIAL_TRANSCRIPT_LIMIT: usize = 8;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Binding {
    device: String,
    project: String,
    folder: String,
    title: String,
    settings: BTreeMap<String, String>,
    sandbox: String,
    workspace: String,
    opened: bool,
}

impl Identity {
    pub(in crate::launch) fn runner_config(&self) -> Option<&BTreeMap<String, String>> {
        match &self.progress {
            Progress::Runner(binding) => Some(&binding.settings),
            _ => None,
        }
    }

    pub(in crate::launch) fn runner_staged(&self) -> bool {
        self.runner_config().is_some()
    }

    pub(super) fn runner_workspace(&self) -> Option<&str> {
        match &self.progress {
            Progress::Runner(binding) => Some(&binding.workspace),
            _ => None,
        }
    }

    pub(super) fn runner_opened(&self) -> bool {
        matches!(&self.progress, Progress::Runner(binding) if binding.opened)
    }
}

impl Start {
    pub(in crate::launch) async fn stage_runner(mut self, cloud: &CloudSession) -> Result<Self> {
        let client = &self.client;
        let device = client.runner_device().context("The runner disconnected.")?;
        let sandbox = client.runner_sandbox_id().context("The sandbox changed.")?;
        if let Some(guest) = &self.guest {
            self.target = guest.destination(&self).await?;
        }
        let project = self
            .target
            .selection()
            .context("Choose the project on this sandbox.")?;
        let assigned = cloud.runner_workspace(client, sandbox, &project.id).await?;
        let binding = Binding::for_start(&self, device, sandbox, assigned.as_deref())?;
        self.chat.ids.progress = Progress::Runner(binding);
        Ok(self)
    }

    pub(super) async fn open_runner(self, cloud: CloudSession) -> Result<Prepared> {
        let Progress::Runner(binding) = &self.chat.ids.progress else {
            anyhow::bail!("Reconnect the original runner to send this chat.");
        };
        let ids = &self.chat.ids;
        let client = &self.client;
        ensure!(
            client.runner_device() == Some(&binding.device)
                && client.runner_sandbox_id() == Some(&binding.sandbox),
            "The sandbox connection changed."
        );
        client.verify_runner().await?;
        let projects: Vec<Project> = client.get("/v1/projects").await?;
        let body = binding.request(ids, &projects)?;
        cloud
            .claim_runner_workspace(
                client,
                &binding.sandbox,
                &binding.project,
                &binding.workspace,
            )
            .await?;
        client.verify_runner().await?;
        let path = format!("/v1/sessions/{}", segment(&ids.session));
        let opened: Opened = client.post(&format!("{path}/open"), &body).await?;
        let workspace = opened.workspace(binding, ids)?;
        let pane = Navigation::load(client, binding, ids, workspace).await?;
        let queue: Vec<history::Queued> = if binding.opened {
            client.get(&format!("{path}/queue")).await?
        } else {
            Vec::new()
        };
        let received = opened
            .transcript
            .received(client, &path, ids, &queue)
            .await?;
        Ok(binding.clone().complete(self, pane, received))
    }
}

impl Binding {
    fn complete(mut self, mut start: Start, pane: Pane, received: bool) -> Prepared {
        let destination = if received {
            Destination::Received
        } else {
            Destination::Runner(self.device.clone())
        };
        self.opened = true;
        start.chat.ids.progress = Progress::Runner(self);
        start.prepared(pane, Vec::new(), destination)
    }

    fn for_start(
        start: &Start,
        device: &str,
        sandbox: &str,
        assigned: Option<&str>,
    ) -> Result<Self> {
        Self::validate_start(start, device)?;
        let selection = start
            .target
            .selection()
            .context("Choose the project on this sandbox.")?;
        ensure!(
            !selection.new_worktree && valid_uuid(&selection.id),
            "Use the sandbox project directory to start this chat."
        );
        let ids = &start.chat.ids;
        let workspace = assigned.unwrap_or(&ids.workspace);
        ensure!(
            !sandbox.is_empty()
                && valid_uuid(workspace)
                && start.guest.as_ref().is_none_or(|guest| {
                    guest.ready.device_id == device
                        && guest.ready.sandbox_id == sandbox
                        && guest.ready.remote_project_id == selection.id
                        && assigned == Some(ids.workspace.as_str())
                }),
            "The sandbox workspace changed."
        );
        match &ids.progress {
            Progress::Runner(saved) => {
                ensure!(
                    saved.sandbox == sandbox
                        && saved.workspace == workspace
                        && (assigned.is_some() || (!saved.opened && saved.device == device)),
                    "The sandbox or workspace changed. Reopen the original sandbox."
                );
                saved.resume(start, &selection.id)
            }
            Progress::Reserved | Progress::Created { .. } => {
                anyhow::bail!("This draft belongs to another server.")
            }
            Progress::Draft | Progress::Starting => {
                Self::new(start, &selection.id, sandbox, workspace)
            }
        }
    }

    fn validate_start(start: &Start, device: &str) -> Result<()> {
        let chat = &start.chat;
        let ids = &chat.ids;
        ensure!(
            start.machine == device && !device.is_empty(),
            "The sandbox connection changed."
        );
        ensure!(
            !start.goal && start.mode.is_none() && start.files.is_empty(),
            "This sandbox accepts text only. Remove attachments, goals and mode changes."
        );
        desktop_chat::validate_runner_message(&chat.text, !start.files.is_empty())
            .map_err(anyhow::Error::msg)?;
        start
            .client
            .validate_runner_prompt(&crate::launch::delivery::prompt(
                &chat.text,
                &ids.action,
                &ids.message,
                &[],
            ))?;
        ensure!(
            [&ids.session, &ids.workspace, &ids.message, &ids.action]
                .into_iter()
                .all(|id| valid_uuid(id)),
            "This draft has invalid chat identifiers."
        );
        Ok(())
    }

    fn resume(&self, start: &Start, project: &str) -> Result<Self> {
        ensure!(
            self.project == project && start.target.cwd().is_none_or(|path| path == self.folder),
            "The sandbox or its checkout changed. Reconnect the original sandbox."
        );
        let chat = &start.chat;
        let original = chat.harness == "codex" && self.settings == chat.settings;
        let unloaded = self.opened && chat.harness.is_empty() && chat.settings.is_empty();
        ensure!(
            original || unloaded,
            "Use the original Codex settings to retry this draft."
        );
        Ok(Self {
            device: start.machine.clone(),
            ..self.clone()
        })
    }

    fn new(start: &Start, project: &str, sandbox: &str, workspace: &str) -> Result<Self> {
        let chat = &start.chat;
        ensure!(chat.harness == "codex", "Choose Codex to use this sandbox.");
        if let Some(field) = &start.model_field {
            ensure!(
                chat.settings
                    .get(field)
                    .is_some_and(|model| !model.trim().is_empty()),
                "Choose a Codex model to use this sandbox."
            );
        }
        let Target::Project(_, directory) = &start.target else {
            anyhow::bail!("The sandbox project folder is still loading.");
        };
        Ok(Self {
            device: start.machine.clone(),
            project: project.to_owned(),
            folder: directory.path.clone(),
            title: title(&chat.text),
            settings: chat.settings.clone(),
            sandbox: sandbox.into(),
            workspace: workspace.into(),
            opened: false,
        })
    }

    fn checkout<'a>(&self, projects: &'a [Project]) -> Result<&'a Project> {
        let project = Project::runner_checkout(projects, &self.device)?;
        ensure!(
            project.id == self.project && project.locations[0].folder_path == self.folder,
            "The sandbox project or folder changed. Check the connection before retrying."
        );
        Ok(project)
    }

    fn request(&self, ids: &Identity, projects: &[Project]) -> Result<Value> {
        let project = self.checkout(projects)?;
        let workspace = &self.workspace;
        let mut body = json!({
            "session": {
                "id": ids.session, "projectId": self.project, "workspaceId": workspace,
                "harnessId": "codex", "title": self.title, "deferAgentSession": true,
                "origin": "codevisor", "configSelections": self.settings
            },
            "update": {
                "workspaceId": workspace, "harnessId": "codex",
                "title": self.title, "titleIntent": "fallback"
            },
            "transcriptLimit": INITIAL_TRANSCRIPT_LIMIT
        });
        if !self.opened {
            body["project"] = json!({
                "id": self.project, "name": project.name, "folderPath": self.folder,
                "origin": "codevisor", "createdAt": project.created_at
            });
        }
        Ok(body)
    }
}

fn valid_uuid(id: &str) -> bool {
    id.len() == 36 && Uuid::parse_str(id).is_ok_and(|uuid| !uuid.is_nil())
}
