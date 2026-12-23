use desktop_core::{
    Client,
    navigation::{Pane, Project},
    segment,
};
use desktop_projects::Selection;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::PathBuf};
use unicode_segmentation::UnicodeSegmentation;
use uuid::Uuid;

#[derive(Clone)]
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

#[derive(Clone)]
pub struct Existing {
    pub workspace: String,
    pub project: String,
    pub pane: String,
    pub worktree: Option<String>,
}

pub struct Start {
    pub client: Client,
    pub ids: Identity,
    pub text: String,
    pub files: Vec<PathBuf>,
    pub project: Option<Selection>,
    pub existing: Option<Existing>,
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
        let pane = match &self.existing {
            None => self.workspace().await?,
            Some(tab) => self.promote(tab).await?,
        };
        let session = pane
            .session_id()
            .ok_or_else(|| anyhow::anyhow!("The server didn't return a chat"))?;
        let path = format!("/v1/sessions/{}/prompt", segment(session));
        self.client
            .post::<Value>(
                &path,
                &json!({
                    "text": self.text, "clientActionId":self.ids.action,
                    "messageId": self.ids.message, "attachments":files
                }),
            )
            .await?;
        Ok(pane)
    }

    async fn attachments(&self) -> anyhow::Result<Vec<Value>> {
        let mut refs = Vec::new();
        for path in &self.files {
            refs.push(desktop_chat::upload(&self.client, path).await?);
        }
        Ok(refs)
    }

    async fn workspace(&self) -> anyhow::Result<Pane> {
        let (project, worktree) = match &self.project {
            Some(selection) => {
                let name =
                    desktop_projects::prepare(&self.client, selection, &self.ids.workspace).await?;
                (selection.id.clone(), name)
            }
            None => {
                let scratch: Project = self
                    .client
                    .post("/v1/projects/scratch", &json!({"id":self.ids.project}))
                    .await?;
                (scratch.id, None)
            }
        };
        let title = title(&self.text);
        let session = self.session(&project, &self.ids.workspace, worktree.as_deref(), &title);
        let body = json!({
            "workspace": { "id": self.ids.workspace, "projectId": project, "name":title, "hasCustomName":false },
            "session":session,
            "pane": { "id":self.ids.session,"title":title }
        });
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
        let title = title(&self.text);
        let session = self.session(
            &tab.project,
            &tab.workspace,
            tab.worktree.as_deref(),
            &title,
        );
        let result: Created = self
            .client
            .post(&path, &json!({"session":session,"title":title}))
            .await?;
        Ok(result.pane)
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
    #[test]
    fn titles_follow_swift_first_line_and_extended_grapheme_limit() {
        assert_eq!(title(" \nFirst\nSecond"), "First");
        assert_eq!(title(" \n"), "New session");
        let family = "👨‍👩‍👧‍👦".repeat(48);
        assert_eq!(title(&family), family);
        assert_eq!(title(&format!("{family}x")), format!("{family}…"));
    }
}
