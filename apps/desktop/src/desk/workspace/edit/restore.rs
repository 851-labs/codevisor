use super::{Desk, Navigation, Workspace, WorkspaceEdit, code_workspace, same_workspace};
use crate::desk::DeskEvent;
use anyhow::{Result, ensure};
use desktop_core::{Client, navigation::Machine, segment, sync::verified_navigation};
use desktop_ui::run_in;
use gpui::{App, Context, Window};
use serde::Deserialize;
use serde_json::json;
use std::{cell::RefCell, collections::HashMap, rc::Rc, time::Duration};

const CHANGED: &str = "This archive or its owner changed. Refresh and review the workspace.";

fn failure(error: &anyhow::Error) -> String {
    if let Some(server) = error.downcast_ref::<desktop_core::ServerError>()
        && server.status.as_u16() == 422
        && let Some(path) = server
            .message
            .strip_prefix("spawn ")
            .and_then(|s| s.strip_suffix(" ENOENT"))
        && path.rsplit(['/', '\\']).next().is_some_and(|name| {
            name.eq_ignore_ascii_case("git") || name.eq_ignore_ascii_case("git.exe")
        })
    {
        return "Couldn’t restore the workspace. Check that the project folder and Git are available on this machine, then try again.".into();
    }
    format!("Couldn’t restore the workspace. {error:#}")
}

fn unique_workspace<'a>(nav: &'a Navigation, id: &str) -> Option<&'a Workspace> {
    let mut candidates = nav
        .workspaces
        .iter()
        .filter(|ws| ws.id.eq_ignore_ascii_case(id));
    let current = candidates.next()?;
    (current.id == id && candidates.next().is_none()).then_some(current)
}

fn same_restore(nav: &Navigation, expected: &Workspace) -> bool {
    unique_workspace(nav, &expected.id).is_some_and(|current| {
        current.server_id == expected.server_id
            && current.project_id == expected.project_id
            && current.created_at == expected.created_at
            && (!current.is_archived || current.archived_at == expected.archived_at)
    })
}

#[derive(Default)]
pub(super) struct Restores(RefCell<HashMap<String, Rc<Workspace>>>);

impl Restores {
    fn watch(&self, ws: &Workspace) -> Rc<Workspace> {
        let attempt = Rc::new(ws.clone());
        self.0.borrow_mut().insert(ws.id.clone(), attempt.clone());
        attempt
    }

    pub(super) fn cancel(&self, id: &str) {
        self.0.borrow_mut().remove(id);
    }

    fn pending(&self, attempt: &Rc<Workspace>) -> bool {
        self.0
            .borrow()
            .get(&attempt.id)
            .is_some_and(|current| Rc::ptr_eq(current, attempt))
    }

    fn finish(&self, attempt: &Rc<Workspace>) -> bool {
        if !self.pending(attempt) {
            return false;
        }
        self.cancel(&attempt.id);
        true
    }

    fn incomplete(
        &self,
        nav: &Navigation,
        server: &str,
        id: &str,
        project: &str,
        created_at: &str,
    ) -> Option<String> {
        let mut pending = self.0.borrow_mut();
        let expected = pending.get(id)?;
        if expected.server_id != server
            || expected.project_id != project
            || expected.created_at != created_at
            || !same_restore(nav, expected)
        {
            return None;
        }
        pending.remove(id).map(|ws| ws.name.clone())
    }
}

impl super::Archives {
    pub(in crate::desk) fn reconcile_restores(&self, nav: &Navigation) {
        self.restores
            .0
            .borrow_mut()
            .retain(|id, expected| self.active(id) || same_restore(nav, expected));
    }
}

impl Desk {
    pub(in crate::desk) fn restore_incomplete(
        &self,
        workspace: &str,
        project: &str,
        created_at: &str,
        cx: &mut Context<Self>,
    ) {
        if let Some(name) = self.archives.restores.incomplete(
            &self.nav,
            &self.machine.id,
            workspace,
            project,
            created_at,
        ) {
            cx.emit(DeskEvent::RestoreIssue {
                name,
                message: "The workspace reopened, but some files couldn’t be restored. Check your worktrees before continuing.".into(),
            });
        }
    }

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
        let attempt = self.archives.restores.watch(&edit.workspace);
        let client = self.client.clone();
        let machine = self.machine.clone();
        run_in(
            window,
            cx,
            async move { edit.restore(&client, &machine).await },
            move |this, result, _, cx| {
                drop(lease);
                if let Err(e) = result {
                    if this.archives.restores.finish(&attempt) {
                        cx.emit(DeskEvent::RestoreIssue {
                            name: attempt.name.clone(),
                            message: failure(&e),
                        });
                    }
                    this.refresh();
                } else {
                    this.wait_for_restore_events(attempt, cx);
                }
                cx.notify();
            },
        )
        .detach();
    }

    fn wait_for_restore_events(&self, attempt: Rc<Workspace>, cx: &mut Context<Self>) {
        self.archives.reconcile_restores(&self.nav);
        if !self.archives.restores.pending(&attempt) {
            return;
        }
        cx.spawn(async move |weak, cx| {
            cx.background_executor()
                .timer(Duration::from_secs(30))
                .await;
            let _ = weak.update(cx, |this, _| {
                if this.archives.restores.finish(&attempt)
                    && this
                        .nav
                        .workspace(&attempt.id)
                        .is_some_and(|ws| same_workspace(&attempt, ws))
                {
                    this.refresh();
                }
            });
        })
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
                && restored.created_at == ws.created_at
                && restored.main_session_id == ws.main_session_id,
            "The machine didn’t confirm the restored workspace."
        );
        Ok(())
    }

    fn can_restore(&self, nav: &Navigation, server: &str, bots: &[Bot]) -> bool {
        let ws = &self.workspace;
        if !ws.is_archived
            || ws.server_id != server
            || !unique_workspace(nav, &ws.id).is_some_and(|fresh| same_workspace(ws, fresh))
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
mod recovery_tests;

#[cfg(test)]
mod tests {
    use super::*;

    pub(super) fn target(nav: &Navigation) -> (WorkspaceEdit, Bot) {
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
