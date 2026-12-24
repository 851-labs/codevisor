use super::Desk;
use desktop_core::{
    ConnectionId,
    navigation::{Navigation, Workspace},
    segment,
};
use desktop_ui::run_in;
use gpui::{Context, PromptButton, PromptLevel, Window};
use serde_json::{Value, json};

const REVIEW: &str = "The workspace or its owner changed. Reopen Archive to review it.";

impl Desk {
    pub(in crate::desk) fn editable_workspace(
        &self,
        id: &str,
        cx: &gpui::App,
    ) -> Option<WorkspaceEdit> {
        if self.loading || self.offline.is_some() || self.client.is_runner() {
            return None;
        }
        let workspace = self.nav.workspace(id)?;
        let bot = match code_workspace(&self.nav, &self.machine.id, id) {
            Some(_) => None,
            None => Some(self.helper_home(workspace, cx)?.to_owned()),
        };
        Some(WorkspaceEdit {
            workspace: workspace.clone(),
            machine: self.machine.name.clone(),
            bot,
        })
    }

    pub(in crate::desk) fn change_archive(
        &mut self,
        id: String,
        archive: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.client.is_runner() {
            return;
        }
        if !archive {
            self.set_archived(id, false, window, cx);
            return;
        }
        self.archive_workspace_on(self.client.connection_id(), &id, window, cx);
    }

    pub(in crate::desk) fn archive_workspace_on(
        &mut self,
        owner: ConnectionId,
        id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.confirm_archive(owner, id, window, cx, move |this, id, window, cx| {
            if owner == this.client.connection_id() {
                this.will_archive(&id, window, cx);
                this.set_archived(id, true, window, cx);
            } else if let Some(peer) = this.peer(owner) {
                peer.update(cx, |desk, cx| desk.set_archived(id, true, window, cx));
            }
        });
    }

    pub(in crate::desk) fn confirm_archive(
        &mut self,
        owner: ConnectionId,
        id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
        archive: impl FnOnce(&mut Self, String, &mut Window, &mut Context<Self>) + 'static,
    ) {
        if !self.visible || window.has_active_prompt() {
            return;
        }
        let Some(edit) = self
            .sidebar_desk(owner, cx)
            .and_then(|host| host.editable_workspace(id, cx))
            .filter(|edit| !edit.workspace.is_archived)
        else {
            return;
        };
        if self.notice.as_deref() == Some(REVIEW) {
            self.notice = None;
            cx.notify();
        }
        let message = archive_message(&edit.workspace.name, &edit.machine);
        self.focus.focus(window, cx);
        let response = window.prompt(
            PromptLevel::Warning,
            "Archive workspace?",
            Some(&message),
            &[
                PromptButton::cancel("Cancel"),
                PromptButton::new("Archive Workspace"),
            ],
            cx,
        );
        cx.spawn_in(window, async move |view, cx| {
            let confirmed = matches!(response.await, Ok(1));
            let _ = cx.update(|window, cx| {
                let _ = view.update(cx, |desk, cx| {
                    if !desk.visible {
                        return;
                    }
                    if !desk.modal_open()
                        && !window.has_active_prompt()
                        && desk.focus.is_focused(window)
                    {
                        desk.focus_current(window, cx);
                    }
                    if !confirmed {
                        return;
                    }
                    if !desk
                        .sidebar_desk(owner, cx)
                        .is_some_and(|host| edit.matches(host, cx))
                    {
                        desk.notice = Some(REVIEW.into());
                        cx.notify();
                        return;
                    }
                    archive(desk, edit.workspace.id, window, cx);
                });
            });
        })
        .detach();
    }

    pub(in crate::desk) fn set_archived(
        &self,
        id: String,
        archive: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.client.is_runner() {
            return;
        }
        let path = format!("/v1/workspaces/{}", segment(&id));
        let client = self.client.clone();
        run_in(
            window,
            cx,
            async move {
                if archive {
                    client
                        .post::<Value>(&format!("{path}/archive"), &json!({}))
                        .await
                } else {
                    client
                        .patch::<Value>(&path, &json!({"isArchived":false}))
                        .await
                }
            },
            move |this, result, _, _| {
                if let Err(e) = result {
                    this.notice = Some(format!("{e:#}"));
                    return;
                }
                this.refresh();
            },
        )
        .detach();
    }
}

fn archive_message(workspace: &str, machine: &str) -> String {
    fn label(value: &str, fallback: &str) -> String {
        let text = value.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.is_empty() {
            fallback.to_owned()
        } else {
            text
        }
    }
    format!(
        "This will archive “{}” on {}.",
        label(workspace, "Untitled workspace"),
        label(machine, "the selected machine")
    )
}

fn code_workspace<'a>(nav: &'a Navigation, machine: &str, id: &str) -> Option<&'a Workspace> {
    let ws = nav.workspace(id)?;
    let project = nav.project(&ws.project_id)?;
    (ws.server_id == machine && !project.is_bot).then_some(ws)
}

pub(in crate::desk) struct WorkspaceEdit {
    pub(in crate::desk) workspace: Workspace,
    machine: String,
    bot: Option<String>,
}

impl WorkspaceEdit {
    pub(in crate::desk) fn matches(&self, host: &Desk, cx: &gpui::App) -> bool {
        host.editable_workspace(&self.workspace.id, cx)
            .is_some_and(|next| {
                next.bot == self.bot
                    && next.machine == self.machine
                    && same_workspace(&self.workspace, &next.workspace)
            })
    }
}

fn same_workspace(original: &Workspace, current: &Workspace) -> bool {
    original.id == current.id
        && original.server_id == current.server_id
        && original.main_session_id == current.main_session_id
        && original.created_at == current.created_at
        && original.name == current.name
        && original.project_id == current.project_id
        && original.is_archived == current.is_archived
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn confirmation_names_the_target_even_if_its_title_spans_multiple_lines() {
        assert_eq!(
            archive_message("Build\nreport", "Test Linux"),
            "This will archive “Build report” on Test Linux."
        );
        assert_eq!(
            archive_message("  ", " "),
            "This will archive “Untitled workspace” on the selected machine."
        );
    }
    #[test]
    fn workspace_edit_rejects_a_project_change_bot_conversion_or_replacement() {
        let mut nav = Navigation::default();
        nav.projects.push(
            serde_json::from_value(json!({
                "id":"p", "name":"project", "locations":[], "isBot":false
            }))
            .unwrap(),
        );
        nav.workspaces.push(
            serde_json::from_value(json!({
                "id":"w", "projectId":"p", "serverId":"mac","handle":"w",
                "isArchived":false,"createdAt":"initial","name":"Workspace"
            }))
            .unwrap(),
        );
        let before = code_workspace(&nav, "mac", "w").unwrap().clone();
        assert!(code_workspace(&nav, "linux", "w").is_none());
        nav.projects[0].is_bot = true;
        assert!(code_workspace(&nav, "mac", "w").is_none());
        nav.workspaces[0].project_id = "other".into();
        assert!(!same_workspace(&before, &nav.workspaces[0]));
        nav.workspaces[0].project_id = "p".into();
        nav.workspaces[0].main_session_id = Some("other".into());
        assert!(!same_workspace(&before, &nav.workspaces[0]));
        nav.workspaces[0].main_session_id = None;
        nav.workspaces[0].created_at = "replacement".into();
        assert!(!same_workspace(&before, &nav.workspaces[0]));
    }
}
