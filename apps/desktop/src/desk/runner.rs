mod recovery;
pub(crate) use recovery::{RunnerChat, RunnerChatState};

use super::{Content, Desk};
use anyhow::{Context as _, Result, ensure};
use desktop_core::{
    Client,
    navigation::{Machine, Navigation, Project, Session, Workspace},
    segment,
    sync::verified_navigation,
};
use gpui::{Context, Window};
use serde_json::json;
use uuid::Uuid;

const CHANGED: &str = "This sandbox chat changed. Reopen Rename to see its current title.";

fn settings_changed(previous: &Session, next: &Session, device: &str) -> bool {
    next.server_id.as_deref() == Some(device)
        && previous.harness_id == "codex"
        && same_chat(previous, next)
        && previous.config_selections != next.config_selections
}

impl Desk {
    pub(super) fn sync_runner_settings(
        &self,
        summaries: &[Session],
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(device) = self.client.runner_device() else {
            return;
        };
        for content in self.views.values() {
            let Content::Chat(_, view) = content else {
                continue;
            };
            let pane = view.read(cx);
            if pane.connection_id() != self.client.connection_id() {
                continue;
            }
            let id = pane.session_id();
            if let Some(next) = summaries.iter().find(|session| session.id == id)
                && let Some(previous) = self.nav.session(id)
                && settings_changed(previous, next, device)
            {
                view.update(cx, |chat, cx| chat.sync_runner_settings(next, window, cx));
            }
        }
    }
}

fn valid_id(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|id| !id.is_nil())
}

pub(super) fn workspace<'a>(nav: &'a Navigation, device: &str, id: &str) -> Option<&'a Workspace> {
    let project = Project::runner_checkout(&nav.projects, device).ok()?;
    let [ws] = nav.workspaces.as_slice() else {
        return None;
    };
    (valid_id(id)
        && ws.id == id
        && ws.server_id == device
        && !ws.is_archived
        && ws.project_id.eq_ignore_ascii_case(&project.id)
        && ws.root_directory.as_ref() == Some(&project.locations[0].folder_path))
    .then_some(ws)
}

pub(super) fn chat<'a>(
    nav: &'a Navigation,
    device: &str,
    workspace_id: &str,
    pane_id: &str,
) -> Option<&'a Session> {
    let ws = workspace(nav, device, workspace_id)?;
    let mut panes = nav
        .panes
        .iter()
        .filter(|pane| pane.id.eq_ignore_ascii_case(pane_id));
    let pane = panes.next()?;
    if !valid_id(pane_id)
        || panes.next().is_some()
        || pane.workspace_id != workspace_id
        || pane.id != pane_id
        || pane.session_id()? != pane_id
        || pane
            .resource_server_id
            .as_deref()
            .is_some_and(|id| id != device)
    {
        return None;
    }
    let mut chats = nav
        .sessions
        .iter()
        .filter(|s| s.id.eq_ignore_ascii_case(pane_id));
    let session = chats.next()?;
    (chats.next().is_none()
        && session.id == pane.id
        && session.server_id.as_deref() == Some(device)
        && session.project_id.eq_ignore_ascii_case(&ws.project_id)
        && session.workspace_id.as_deref() == Some(workspace_id)
        && session.cwd == ws.root_directory
        && session.created_at == pane.created_at
        && !session.is_archived
        && session.harness_id == "codex")
        .then_some(session)
}

fn same_chat(expected: &Session, other: &Session) -> bool {
    expected.id == other.id
        && expected.created_at == other.created_at
        && expected.server_id == other.server_id
        && expected.workspace_id == other.workspace_id
        && expected.project_id == other.project_id
        && expected.cwd == other.cwd
        && expected.harness_id == other.harness_id
        && !other.is_archived
}

fn title_matches(expected: &Session, other: &Session, title: &str) -> bool {
    same_chat(expected, other) && other.title == title
}

pub(super) async fn rename(
    client: &Client,
    machine: &Machine,
    expected: &Session,
    name: &str,
) -> Result<()> {
    let device = client.runner_device().context(CHANGED)?;
    let workspace_id = expected.workspace_id.as_deref().context(CHANGED)?;
    let nav = verified_navigation(client.clone(), machine).await?;
    let current = chat(&nav, device, workspace_id, &expected.id).context(CHANGED)?;
    ensure!(
        title_matches(expected, current, &expected.title),
        "{CHANGED}"
    );
    let path = format!("/v1/sessions/{}", segment(&current.id));
    let body = json!({"title":name, "titleIntent":"rename"});
    let updated: Session = client.patch(&path, &body).await?;
    ensure!(
        title_matches(current, &updated, name),
        "The sandbox didn’t confirm this rename. Refresh the chat to check its title."
    );
    Ok(())
}

#[cfg(test)]
pub(super) mod tests;
