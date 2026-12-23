use super::Target;
use anyhow::Context as _;
use desktop_core::{
    Client,
    navigation::{Pane, Project},
    segment,
};
use desktop_projects::PreparedWorktree;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf};
use unicode_segmentation::UnicodeSegmentation;
use uuid::Uuid;

#[derive(Clone, PartialEq, Eq, serde::Serialize, Deserialize)]
pub struct Identity {
    project: String,
    workspace: String,
    session: String,
    message: String,
    action: String,
}

impl Default for Identity {
    fn default() -> Self {
        let id = || Uuid::new_v4().to_string();
        Self {
            project: id(),
            workspace: id(),
            session: id(),
            message: id(),
            action: id(),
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

pub struct Start {
    pub client: Client,
    pub chat: Chat,
    pub files: Vec<super::files::StagedFile>,
    pub attachment_directory: PathBuf,
    pub machine: String,
    pub target: Target,
}

pub struct Chat {
    pub ids: Identity,
    pub text: String,
    pub harness: String,
    pub settings: BTreeMap<String, String>,
}

#[derive(Deserialize)]
struct Created {
    pane: Pane,
}

impl Start {
    pub async fn send(self) -> anyhow::Result<Pane> {
        let files = self.attachments().await?;
        let pane = self.create_pane().await?;
        let session = pane
            .session_id()
            .ok_or_else(|| anyhow::anyhow!("The server didn't return a chat"))?;
        let path = format!("/v1/sessions/{}/prompt", segment(session));
        self.client
            .post_prompt::<Value>(
                &path,
                &json!({
                    "text": self.chat.text, "clientActionId": self.chat.ids.action,
                    "messageId": self.chat.ids.message, "attachments": files
                }),
            )
            .await?;
        Ok(pane)
    }

    async fn attachments(&self) -> anyhow::Result<Vec<Value>> {
        let mut refs = Vec::new();
        for file in &self.files {
            let path = file.path(&self.attachment_directory).await?;
            refs.push(desktop_chat::upload(&self.client, &path).await?);
        }
        Ok(refs)
    }

    async fn create_pane(&self) -> anyhow::Result<Pane> {
        let body = match &self.target {
            Target::Pane(tab) => return self.promote(tab).await,
            Target::Pending(_) => anyhow::bail!("The project folder is still loading."),
            Target::Project(selection, directory) => {
                let tree = desktop_projects::prepare_worktree(
                    &self.client,
                    selection,
                    &self.chat.ids.workspace,
                )
                .await?;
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

    async fn promote(&self, tab: &Existing) -> anyhow::Result<Pane> {
        let path = format!(
            "/v1/workspaces/{}/panes/{}/promote-chat",
            segment(&tab.workspace),
            segment(&tab.pane)
        );
        let result: Created = self.client.post(&path, &self.chat.pane_body(tab)).await?;
        Ok(result.pane)
    }
}

impl Chat {
    fn pane_body(&self, tab: &Existing) -> Value {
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

fn title(prompt: &str) -> String {
    let line = prompt.trim().lines().next().unwrap_or("New session");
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
        let family = "👨‍👩‍👧‍👦".repeat(48);
        assert_eq!(title(&family), family);
        assert_eq!(title(&format!("{family}x")), format!("{family}…"));
    }
}
