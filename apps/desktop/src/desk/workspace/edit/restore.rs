use super::{Desk, Navigation, Workspace, WorkspaceEdit, code_workspace, same_workspace};
use anyhow::{Result, ensure};
use desktop_core::{Client, navigation::Machine, segment, sync::verified_navigation};
use desktop_ui::run_in;
use gpui::{App, Context, Window};
use serde::Deserialize;
use serde_json::json;

const CHANGED: &str = "This archive or its owner changed. Refresh and review the workspace.";

impl Desk {
    pub(in crate::desk) fn restore_target(&self, id: &str, cx: &App) -> Option<WorkspaceEdit> {
        self.workspace_edit(id, cx)
            .filter(|edit| edit.workspace.is_archived && !self.archives.active(id))
    }

    pub(in crate::desk) fn restore_workspace(
        &self,
        edit: WorkspaceEdit,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let id = &edit.workspace.id;
        if !self
            .restore_target(id, cx)
            .is_some_and(|now| edit.same_target(&now))
        {
            return;
        }
        let Ok(lease) = self.archives.begin(id) else {
            return;
        };
        let client = self.client.clone();
        let machine = self.machine.clone();
        run_in(
            window,
            cx,
            async move { edit.restore(&client, &machine).await },
            move |this, result, _, cx| {
                drop(lease);
                if let Err(e) = result {
                    this.notice = Some(format!("{e:#}"));
                }
                this.refresh();
                cx.notify();
            },
        )
        .detach();
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bot {
    server_id: String,
    project_id: String,
    session_id: String,
    workspace_id: String,
    is_archived: bool,
}

impl WorkspaceEdit {
    async fn restore(&self, client: &Client, machine: &Machine) -> Result<()> {
        let ws = &self.workspace;
        let roster = if self.bot.is_some() {
            client.verify_connection().await?;
            client.get::<Vec<Bot>>("/v1/bots").await?
        } else {
            Vec::new()
        };
        let nav = verified_navigation(client.clone(), machine).await?;
        ensure!(self.can_restore(&nav, &machine.id, &roster), CHANGED);
        let path = format!("/v1/workspaces/{}", segment(&ws.id));
        let restored: Workspace = client.patch(&path, &json!({"isArchived":false})).await?;
        ensure!(
            !restored.is_archived
                && restored.id == ws.id
                && restored.server_id == machine.id
                && restored.project_id == ws.project_id
                && restored.main_session_id == ws.main_session_id,
            "The machine didn’t confirm the restored workspace."
        );
        Ok(())
    }

    fn can_restore(&self, nav: &Navigation, server: &str, bots: &[Bot]) -> bool {
        let ws = &self.workspace;
        if !ws.is_archived
            || ws.server_id != server
            || !nav
                .workspace(&ws.id)
                .is_some_and(|fresh| same_workspace(ws, fresh))
        {
            return false;
        }
        let Some(expected) = self.bot.as_deref() else {
            return code_workspace(nav, server, &ws.id).is_some();
        };
        let mut owners = bots
            .iter()
            .filter(|bot| bot.project_id.eq_ignore_ascii_case(&ws.project_id));
        let Some(owner) = owners.next() else {
            return false;
        };
        owners.next().is_none()
            && !owner.is_archived
            && owner.server_id == server
            && owner.session_id.eq_ignore_ascii_case(expected)
            && nav
                .bot_helper_home(server, ws, [owner.session_id.as_str()])
                .is_some_and(|home| {
                    home.workspace_id
                        .as_deref()
                        .is_some_and(|id| id.eq_ignore_ascii_case(&owner.workspace_id))
                })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(nav: &Navigation) -> (WorkspaceEdit, Bot) {
        (
            WorkspaceEdit {
                workspace: nav.workspaces[1].clone(),
                machine: "Test".into(),
                bot: Some("primary".into()),
            },
            Bot {
                server_id: "home".into(),
                project_id: "project".into(),
                session_id: "primary".into(),
                workspace_id: "home".into(),
                is_archived: false,
            },
        )
    }

    #[test]
    fn restoring_a_helper_needs_a_unique_matching_live_roster_record() {
        let nav = crate::desk::archived::archived_helper();
        let (edit, bot) = target(&nav);
        let check = |bot: &Bot| edit.can_restore(&nav, "home", std::slice::from_ref(bot));
        assert!(check(&bot));
        assert!(!edit.can_restore(&nav, "home", &[]));
        assert!(!edit.can_restore(&nav, "other", std::slice::from_ref(&bot)));
        assert!(!edit.can_restore(&nav, "home", &[bot, target(&nav).1]));
        for change in [
            |bot: &mut Bot| bot.server_id = "peer".into(),
            |bot: &mut Bot| bot.project_id = "other".into(),
            |bot: &mut Bot| bot.workspace_id = "workspace".into(),
            |bot: &mut Bot| bot.session_id = "session".into(),
            |bot: &mut Bot| bot.is_archived = true,
        ] {
            let mut bot = target(&nav).1;
            change(&mut bot);
            assert!(!check(&bot));
        }
    }

    #[test]
    fn restoration_rejects_replacement_and_conversion_in_both_directions() {
        let mut nav = crate::desk::archived::archived_helper();
        let (mut edit, bot) = target(&nav);
        nav.workspaces[1].created_at = "new".into();
        assert!(!edit.can_restore(&nav, "home", std::slice::from_ref(&bot)));
        nav.workspaces[1] = edit.workspace.clone();
        nav.projects[0].is_bot = false;
        assert!(!edit.can_restore(&nav, "home", &[bot]));
        edit.bot = None;
        assert!(edit.can_restore(&nav, "home", &[]));
        nav.projects[0].is_bot = true;
        assert!(!edit.can_restore(&nav, "home", &[]));
    }
}
