mod runner;

use super::{Target, delivery::Destination};
use anyhow::{Context as _, ensure};
use desktop_core::{
    Client,
    navigation::{Pane, Project},
};
use desktop_projects::PreparedWorktree;
use desktop_transcript::WorktreeProgress;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf};
use unicode_segmentation::UnicodeSegmentation;
use uuid::Uuid;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Identity {
    project: String,
    workspace: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    worktree_retry: Option<Uuid>,
    session: String,
    message: String,
    action: String,
    #[serde(default = "Uuid::new_v4")]
    mode_action: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) execution: Option<super::pending::Execution>,
    #[serde(default)]
    progress: Progress,
}

#[derive(Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
enum Progress {
    #[default]
    Draft,
    Reserved,
    Starting,
    Created {
        pane: Value,
        uploads: BTreeMap<Uuid, Value>,
    },
    Runner(runner::Binding),
}

impl Identity {
    pub fn adopt(&mut self, id: &str) {
        self.session = id.to_owned();
        self.reserve();
    }

    pub fn reserve(&mut self) {
        if self.progress == Progress::Draft {
            self.progress = Progress::Reserved;
        }
    }

    pub(super) fn worktree_attempt(&self) -> desktop_projects::WorktreeAttempt {
        if self.execution.is_some() {
            desktop_projects::WorktreeAttempt::Resume
        } else {
            desktop_projects::WorktreeAttempt::New
        }
    }

    pub(super) fn resumes_worktree(&self, project: Option<&desktop_projects::Selection>) -> bool {
        self.progress == Progress::Starting
            && self.execution.is_some()
            && project.is_some_and(|p| p.new_worktree)
    }

    fn worktree_id(&self) -> String {
        self.worktree_retry
            .map_or_else(|| self.workspace.clone(), |id| id.to_string())
    }

    pub(super) fn retry_failed_worktree(&mut self) -> bool {
        if self.progress != Progress::Starting {
            return false;
        }
        self.worktree_retry = Some(Uuid::new_v4());
        true
    }

    pub(super) fn workspace(&self) -> &str {
        &self.workspace
    }
    pub(super) fn pending_workspace(&self) -> &str {
        self.runner_workspace().unwrap_or(&self.workspace)
    }

    pub(super) fn project(&self) -> &str {
        &self.project
    }

    pub(super) fn bind_execution(&mut self, target: super::pending::Execution) -> bool {
        if let Some(current) = &self.execution {
            return current == &target;
        }
        self.execution = Some(target);
        true
    }

    pub fn begin(&mut self) {
        if matches!(self.progress, Progress::Draft | Progress::Reserved) {
            self.progress = Progress::Starting;
        }
    }

    pub fn pending_session(&self) -> Option<&str> {
        (self.progress != Progress::Draft).then_some(&self.session)
    }

    pub(super) fn reserved(&self) -> Option<&str> {
        (self.progress == Progress::Reserved).then_some(&self.session)
    }

    pub(super) fn resume_draft(&mut self) {
        self.progress = Progress::Reserved;
    }

    pub(super) fn message(&self) -> &str {
        &self.message
    }

    pub fn created(&self) -> bool {
        matches!(self.progress, Progress::Created { .. }) || self.runner_opened()
    }

    pub fn edited(&mut self) {
        if self.created() {
            self.message = Uuid::new_v4().to_string();
            self.action = Uuid::new_v4().to_string();
        }
    }

    fn checkpoint(&mut self, raw: Value, uploads: BTreeMap<Uuid, Value>) -> anyhow::Result<Pane> {
        let pane: Pane = serde_json::from_value(raw.clone())?;
        ensure!(
            pane.session_id()
                .is_some_and(|id| id.eq_ignore_ascii_case(&self.session)),
            "The server didn't return the requested chat."
        );
        self.progress = Progress::Created { pane: raw, uploads };
        Ok(pane)
    }

    pub(super) fn goal_files(
        &self,
        files: &[super::files::StagedFile],
    ) -> anyhow::Result<Option<desktop_chat::ComposerDraft>> {
        if files.is_empty() {
            return Ok(None);
        }
        let files = files
            .iter()
            .map(|file| self.uploaded(&file.id))
            .collect::<Option<Vec<_>>>()
            .context("Review the attachments before continuing this chat.")?;
        Ok(Some(serde_json::from_value(json!({"attachments":files}))?))
    }

    fn uploaded(&self, id: &Uuid) -> Option<&Value> {
        match &self.progress {
            Progress::Created { uploads, .. } => uploads.get(id),
            _ => None,
        }
    }
}

impl Default for Identity {
    fn default() -> Self {
        let id = || Uuid::new_v4().to_string();
        Self {
            project: id(),
            workspace: id(),
            worktree_retry: None,
            session: id(),
            message: id(),
            action: id(),
            mode_action: Uuid::new_v4(),
            execution: None,
            progress: Progress::Draft,
        }
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct Existing {
    pub workspace: String,
    pub project: String,
    pub pane: String,
    pub worktree: Option<String>,
}

pub(super) struct Start {
    pub client: Client,
    pub worktree_attempt: desktop_projects::WorktreeAttempt,
    pub guest: Option<super::sandbox::Guest>,
    pub chat: Chat,
    pub files: Vec<super::files::StagedFile>,
    pub attachment_directory: PathBuf,
    pub machine: String,
    pub target: Target,
    pub goal: bool,
    pub mode: Option<String>,
    pub model_field: Option<String>,
}

pub(super) struct Chat {
    pub ids: Identity,
    pub text: String,
    pub harness: String,
    pub settings: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct Created {
    pane: Value,
}

pub(super) struct Prepared {
    pub harness: String,
    pub ids: Identity,
    pub pane: Pane,
    pub delivery: super::delivery::Delivery,
}

fn setup_rejected(error: &anyhow::Error) -> bool {
    error.is::<desktop_projects::WorktreeSetupFailure>()
        || error
            .downcast_ref::<desktop_core::ServerError>()
            .is_some_and(|error| matches!(error.status.as_u16(), 400 | 401 | 403 | 404 | 422))
}

impl Start {
    pub(super) fn new_worktree(&self) -> bool {
        !self.client.is_runner()
            && self.guest.is_none()
            && !self.chat.ids.created()
            && matches!(&self.target, Target::Project(selection, _) if selection.new_worktree)
    }

    pub async fn prepare(
        mut self,
        cloud: Option<desktop_machines::CloudSession>,
        progress: Option<WorktreeProgress>,
    ) -> anyhow::Result<Prepared> {
        if self.client.is_runner() {
            return self
                .open_runner(cloud.context("Reconnect to Cloud to send this chat.")?)
                .await;
        }
        ensure!(
            !self.chat.ids.runner_staged(),
            "Reconnect the original runner to send this chat."
        );
        if let Some(guest) = &self.guest {
            self.target = guest.destination(&self).await?;
        }
        if self.guest.is_none()
            && !self.chat.ids.created()
            && let Target::Project(selection, directory) = &self.target
        {
            let current =
                desktop_projects::ProjectDirectory::load(&self.client, &self.machine, selection)
                    .await?;
            ensure!(
                current.as_ref() == Some(directory),
                "This project’s checkout changed. Select the project again."
            );
        }
        if let Target::Pane(tab) = &self.target {
            self.client.verify_connection().await?;
            if self.chat.ids.created() || !self.files.is_empty() {
                let raw = tab
                    .bound(&self.client, &self.machine, &self.chat.ids)
                    .await?;
                let status = tab
                    .check_session(
                        &self.client,
                        &self.machine,
                        &self.chat.ids,
                        self.goal.then_some(self.chat.text.as_str()),
                    )
                    .await?;
                match status {
                    super::promotion::State::Started => {
                        return Err(super::promotion::Started.into());
                    }
                    super::promotion::State::Received => {
                        let pane = serde_json::from_value(raw)?;
                        let files = self
                            .files
                            .iter()
                            .filter_map(|file| self.chat.ids.uploaded(&file.id).cloned())
                            .collect();
                        return Ok(self.prepared(pane, files, Destination::Received));
                    }
                    super::promotion::State::Available => {}
                }
            }
        }
        let check_delivery = self.chat.ids.created() && !self.goal && self.target.pane().is_none();
        let mut uploads = BTreeMap::new();
        let mut files = Vec::new();
        for file in &self.files {
            let reference = match self.chat.ids.uploaded(&file.id) {
                Some(value) => value.clone(),
                None => {
                    let stream = file.open_for_upload(&self.attachment_directory).await?;
                    desktop_chat::upload_staged(&self.client, &file.name, stream).await?
                }
            };
            uploads.insert(file.id, reference.clone());
            files.push(reference);
        }

        let pane = match (&self.chat.ids.progress, &self.target) {
            (Progress::Created { .. }, Target::Pane(tab)) => {
                tab.bound(&self.client, &self.machine, &self.chat.ids)
                    .await?
            }
            (Progress::Created { pane, .. }, _) => pane.clone(),
            _ => self.create_pane(progress).await?,
        };
        let pane = self.chat.ids.checkpoint(pane, uploads)?;
        let workspace = match &self.target {
            Target::Pane(tab) => &tab.workspace,
            _ => &self.chat.ids.workspace,
        };
        ensure!(
            pane.workspace_id.eq_ignore_ascii_case(workspace)
                && pane
                    .resource_server_id
                    .as_ref()
                    .is_none_or(|server| *server == self.machine),
            "The server returned a chat from another workspace or machine."
        );
        let destination = if check_delivery
            && desktop_chat::first_prompt_received(
                &self.client,
                &self.machine,
                &self.chat.ids.session,
                &self.chat.ids.message,
            )
            .await?
        {
            Destination::Received
        } else {
            Destination::Server
        };
        Ok(self.prepared(pane, files, destination))
    }

    fn prepared(self, pane: Pane, files: Vec<Value>, destination: Destination) -> Prepared {
        let delivery = super::delivery::Delivery {
            destination,
            session: self.chat.ids.session.clone(),
            action: self.chat.ids.action.clone(),
            mode_action: self.chat.ids.mode_action,
            message: self.chat.ids.message.clone(),
            text: self.chat.text,
            goal: self.goal,
            mode: self.mode,
            files,
        };
        Prepared {
            harness: self.chat.harness,
            ids: self.chat.ids,
            pane,
            delivery,
        }
    }

    async fn worktree(
        &self,
        selection: &desktop_projects::Selection,
        progress: Option<WorktreeProgress>,
    ) -> anyhow::Result<Option<PreparedWorktree>> {
        if !selection.new_worktree {
            return Ok(None);
        }
        if let Some(live) = &progress {
            live.start();
        }
        let result = desktop_projects::prepare_worktree_with_log(
            &self.client,
            selection,
            &self.chat.ids.worktree_id(),
            self.worktree_attempt,
            |entry| {
                if let Some(live) = &progress {
                    live.append(&entry.line);
                }
            },
        )
        .await;
        if let Some(live) = progress {
            match result {
                Ok(_) => live.succeeded(),
                Err(e) if setup_rejected(&e) => {
                    let display = live.failed(&e.to_string());
                    return Err(e.context(display));
                }
                Err(e) => return Err(e),
            }
        }
        let tree = result?;
        self.client.verify_connection().await?;
        Ok(tree)
    }

    async fn create_pane(&self, progress: Option<WorktreeProgress>) -> anyhow::Result<Value> {
        let body = match &self.target {
            Target::Pane(tab) => {
                return tab
                    .prepare(
                        &self.client,
                        &self.machine,
                        &self.chat,
                        self.model_field.as_deref(),
                    )
                    .await;
            }
            Target::Missing(_) => {
                anyhow::bail!("Set up the project on this machine before sending.")
            }
            Target::Pending(_) => anyhow::bail!("The project folder is still loading."),
            Target::Project(selection, directory) => {
                let tree = self.worktree(selection, progress).await?;
                self.chat.workspace_body(
                    &selection.id,
                    &selection.name,
                    &directory.path,
                    tree.as_ref(),
                )
            }
            Target::Scratch => {
                let scratch: Project = self
                    .client
                    .post("/v1/projects/scratch", &json!({"id":self.chat.ids.project}))
                    .await?;
                self.chat.scratch_body(&scratch, &self.machine)?
            }
        };
        Ok(self
            .client
            .post::<Created>("/v1/workspaces", &body)
            .await?
            .pane)
    }
}

impl Chat {
    pub(super) fn pane_body(&self, tab: &Existing) -> Value {
        let title = title(&self.text);
        let session = self.session(
            &tab.project,
            &tab.workspace,
            tab.worktree.as_deref(),
            &title,
        );
        json!({ "session": session, "title": title })
    }

    fn scratch_body(&self, project: &Project, machine: &str) -> anyhow::Result<Value> {
        let folder = project
            .locations
            .iter()
            .find(|folder| folder.server_id.eq_ignore_ascii_case(machine))
            .context("The scratch folder is unavailable on this machine.")?;
        Ok(self.workspace_body(&project.id, &project.name, &folder.folder_path, None))
    }

    fn workspace_body(
        &self,
        project: &str,
        project_name: &str,
        folder: &str,
        worktree: Option<&PreparedWorktree>,
    ) -> Value {
        let title = title(&self.text);
        let name = worktree.map(|tree| tree.name.as_str());
        let session = self.session(project, &self.ids.workspace, name, &title);
        json!({
            "workspace": {
                "id": self.ids.workspace, "projectId": project,
                "name": name.unwrap_or(project_name), "hasCustomName": false,
                "rootDirectory": worktree.map_or(folder, |tree| tree.path.as_str())
            },
            "session": session,
            "pane": { "id": self.ids.session, "title": title }
        })
    }

    fn session(
        &self,
        project: &str,
        workspace: &str,
        worktree: Option<&str>,
        title: &str,
    ) -> Value {
        let mut session = json!({
            "id":self.ids.session, "projectId":project, "workspaceId": workspace,
            "harnessId":self.harness, "title":title, "deferAgentSession":true,
            "origin":"codevisor", "configSelections":self.settings
        });
        if let Some(name) = worktree {
            session["worktreeName"] = json!(name);
        }
        session
    }
}

pub(super) fn title(prompt: &str) -> String {
    let readable = prompt
        .contains("<codevisor-quote ")
        .then(|| desktop_transcript::QuotedPrompt::from_prompt(prompt));
    let source = readable.as_ref().map_or(prompt, |message| message.text());
    let line = source.trim().lines().next().unwrap_or("New session");
    let mut chars = line.graphemes(true);
    let mut title = chars.by_ref().take(48).collect::<String>();
    if chars.next().is_some() {
        title.push('…');
    }
    title
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        drafts::Drafts,
        launch::{ActiveDraft, files::StagedFile},
        profile::ServerState,
    };

    #[tokio::test]
    #[ignore = "requires a delivered worktree chat and explicit test session and message IDs"]
    async fn a_lost_first_send_receipt_recognizes_the_live_message_without_posting()
    -> anyhow::Result<()> {
        let id = |key| -> anyhow::Result<String> {
            Ok(std::env::var(key)?.parse::<Uuid>()?.to_string())
        };
        let session = id("CODEVISOR_DESKTOP_TEST_SESSION")?;
        let message = id("CODEVISOR_DESKTOP_TEST_MESSAGE")?;
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../tmp/.codevisor/data/server-port.json");
        let record: Value = serde_json::from_slice(&std::fs::read(path)?)?;
        let port = u16::try_from(record["port"].as_u64().context("Missing port")?)?;
        let client = Client::new(&format!("http://127.0.0.1:{port}"), None)?;
        let health: Value = client.get("/v1/health").await?;
        ensure!(
            record["bootId"].is_string()
                && health["bootId"] == record["bootId"]
                && health["processId"] == record["pid"]
        );
        let machine: desktop_core::navigation::Machine = client.get("/v1/info").await?;
        let nav: Value = client.get("/v1/navigation").await?;
        let pane = nav["panes"]
            .as_array()
            .context("Missing panes")?
            .iter()
            .find(|p| p["resourceId"] == session && p["resourceKind"] == "session")
            .context("No pane for development chat")?;
        let mut ids = Identity {
            session,
            message,
            workspace: pane["workspaceId"]
                .as_str()
                .context("Missing workspace")?
                .to_owned(),
            ..Default::default()
        };
        ids.checkpoint(pane.clone(), BTreeMap::new())?;
        let prepared = Start {
            client,
            worktree_attempt: ids.worktree_attempt(),
            machine: machine.id,
            guest: None,
            target: Target::Scratch,
            files: Vec::new(),
            attachment_directory: PathBuf::new(),
            goal: false,
            mode: None,
            model_field: None,
            chat: Chat {
                ids,
                text: String::new(),
                harness: String::new(),
                settings: BTreeMap::new(),
            },
        }
        .prepare(None, None)
        .await?;
        ensure!(matches!(
            prepared.delivery.destination,
            Destination::Received
        ));
        Ok(())
    }

    #[test]
    fn terminal_setup_retry_separates_logs_without_changing_the_chat_or_delivery() {
        let mut ids = Identity::default();
        assert!(!ids.retry_failed_worktree());
        ids.begin();
        assert_eq!(ids.worktree_id(), ids.workspace());
        let mut legacy = serde_json::to_value(&ids).unwrap();
        assert!(legacy.get("worktree_retry").is_none());
        assert!(ids.retry_failed_worktree());
        assert_ne!(ids.worktree_id(), ids.workspace());
        legacy["worktree_retry"] = json!(ids.worktree_id());
        assert_eq!(serde_json::to_value(&ids).unwrap(), legacy);
        let mut resumed: Identity = serde_json::from_value(legacy).unwrap();
        resumed.begin();
        assert_eq!(resumed.worktree_id(), ids.worktree_id());
        assert!(resumed.retry_failed_worktree());
        assert_ne!(resumed.worktree_id(), ids.worktree_id());
        assert_eq!(resumed.session, ids.session);
        assert_eq!(resumed.workspace(), ids.workspace());
        assert_eq!(resumed.message, ids.message);
        assert_eq!(resumed.action, ids.action);
    }

    #[test]
    fn failed_delivery_restores_the_same_chat_action_and_uploads_even_after_restart() {
        let mut ids = Identity {
            action: "attempt".into(),
            message: "message".into(),
            ..Default::default()
        };
        assert_eq!(ids.pending_session(), None);
        ids.begin();
        let pane = json!({"id":"pane","workspaceId":"work","providerId":"codevisor","paneType":"chat","title":"New Chat",
            "resourceKind":"session","resourceId":ids.session,"createdAt":"","revision":1});
        let file = Uuid::nil();
        let uploads = BTreeMap::from([(file, json!({"fileId":"uploaded"}))]);
        ids.checkpoint(pane, uploads).unwrap();
        let saved = serde_json::to_string(&ids).unwrap();
        let mut retry: Identity = serde_json::from_str(&saved).unwrap();
        retry.begin();
        assert!(retry.created());
        assert!(!retry.retry_failed_worktree());
        assert_eq!(retry.pending_session(), Some(ids.session.as_str()));
        assert_eq!(retry.uploaded(&file), Some(&json!({"fileId":"uploaded"})));
        assert_eq!(retry.action, ids.action);
        assert_eq!(retry.message, ids.message);
        assert_eq!(retry.mode_action, ids.mode_action);
        retry.edited();
        assert_eq!(retry.pending_session(), ids.pending_session());
        assert_eq!(retry.uploaded(&file), ids.uploaded(&file));
        assert_ne!(retry.action, ids.action);
        assert_ne!(retry.message, ids.message);
        assert_eq!(retry.mode_action, ids.mode_action);
    }

    #[tokio::test]
    async fn repeated_draft_saves_preserve_the_goal_attempt_until_the_payload_changes()
    -> anyhow::Result<()> {
        let temp = tempfile::tempdir()?;
        let (store, writer) = Drafts::load(temp.path())?;
        let (mut draft, _) = ActiveDraft::restore(
            "host".into(),
            "host".into(),
            store,
            &ServerState::default(),
            None,
            None,
        );
        draft.goal = true;
        draft.identity.adopt("session");
        draft.identity.action = "goal-attempt".into();
        let pane = json!({
            "id":"pane","workspaceId":"work","providerId":"codevisor","paneType":"chat",
            "title":"Goal","resourceKind":"session","resourceId":"session","createdAt":"","revision":1
        });
        draft.identity.checkpoint(pane, BTreeMap::new())?;
        draft.save("finish");
        draft.save("finish\n");
        draft.files.push(StagedFile {
            id: Uuid::nil(),
            name: "notes".into(),
        });
        draft.save("finish\n");
        assert_eq!(draft.identity.action, "goal-attempt");
        draft.save("revise");
        assert_ne!(draft.identity.action, "goal-attempt");
        assert_eq!(draft.identity.pending_session(), Some("session"));
        drop(draft);
        writer.await?;
        Ok(())
    }

    #[test]
    fn a_response_for_another_chat_cannot_redirect_the_first_message() {
        let mut ids = Identity::default();
        ids.begin();
        let pane = json!({"id":"pane","workspaceId":"work","providerId":"codevisor","paneType":"chat",
            "title":"New Chat","resourceKind":"session","resourceId":"other","createdAt":"","revision":1});
        assert!(ids.checkpoint(pane, BTreeMap::new()).is_err());
        assert!(!ids.created());
    }

    fn request() -> Chat {
        Chat {
            ids: Identity::default(),
            text: "Fix the build\nDetails".into(),
            harness: "agent".into(),
            settings: BTreeMap::new(),
        }
    }

    #[test]
    fn worktree_is_the_workspace_root_and_name_but_the_prompt_titles_the_chat() {
        let request = request();
        let tree = PreparedWorktree {
            name: "prawn".into(),
            path: r"D:\checkouts\prawn".into(),
        };
        let body = request.workspace_body("app", "App", r"D:\App", Some(&tree));
        assert_eq!(body["workspace"]["id"], request.ids.workspace);
        assert_eq!(body["session"]["workspaceId"], request.ids.workspace);
        assert_eq!(body["workspace"]["rootDirectory"], r"D:\checkouts\prawn");
        assert_eq!(body["workspace"]["name"], "prawn");
        assert_eq!(body["workspace"]["hasCustomName"], false);
        assert_eq!(body["session"]["worktreeName"], "prawn");
        assert_eq!(body["session"]["title"], "Fix the build");
        assert_eq!(body["pane"]["title"], "Fix the build");
    }

    #[test]
    fn project_directory_is_an_explicit_workspace_root_without_a_worktree() {
        let body = request().workspace_body("app", "App", "/src/App", None);
        assert_eq!(body["workspace"]["name"], "App");
        assert_eq!(body["workspace"]["rootDirectory"], "/src/App");
        assert_eq!(body["session"]["projectId"], "app");
        assert!(body["session"].get("worktreeName").is_none());
    }

    #[test]
    fn a_new_chat_in_an_existing_pane_inherits_the_host_worktree() {
        let body = request().pane_body(&Existing {
            project: "host-project".into(),
            workspace: "host-workspace".into(),
            pane: "new-tab".into(),
            worktree: Some("host-tree".into()),
        });
        assert_eq!(body["session"]["projectId"], "host-project");
        assert_eq!(body["session"]["workspaceId"], "host-workspace");
        assert_eq!(body["session"]["worktreeName"], "host-tree");
        assert!(body.get("workspace").is_none());
    }

    #[test]
    fn scratch_chat_uses_only_the_active_machines_checkout() {
        let scratch = serde_json::from_value(json!({
            "id": "scratch",
            "name": "Notes",
            "locations": [
                { "serverId": "other", "folderPath": "/other" },
                { "serverId": "BUILD", "folderPath": "/scratch/notes" }
            ]
        }))
        .unwrap();
        let chat = request();
        let body = chat.scratch_body(&scratch, "build").unwrap();
        assert_eq!(body["workspace"]["rootDirectory"], "/scratch/notes");
        assert_eq!(body["workspace"]["name"], "Notes");
        assert_eq!(body["session"]["projectId"], "scratch");
        assert!(chat.scratch_body(&scratch, "missing").is_err());
    }

    #[test]
    fn titles_follow_swift_first_line_and_extended_grapheme_limit() {
        assert_eq!(title(" \nFirst\nSecond"), "First");
        assert_eq!(title(" \n"), "New session");
        assert_eq!(
            title(
                r#"Consider <codevisor-quote role="assistant" message="1">this</codevisor-quote> too"#
            ),
            "Consider “this” too"
        );
        let family = "👨‍👩‍👧‍👦".repeat(48);
        assert_eq!(title(&family), family);
        assert_eq!(title(&format!("{family}x")), format!("{family}…"));
    }
}
