use super::{Content, Desk, Destination};
use crate::startup::frame::Frame;
use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::Navigation;
use gpui::{Context, Window};
use uuid::Uuid;

impl Desk {
    pub(crate) fn frame_ready(
        &mut self,
        spec: &Frame,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        ensure!(self.offline.is_none(), "The worktree connection was lost.");
        if self.loading {
            return Ok(false);
        }
        let target = spec
            .tab
            .map(|id| destination(&self.nav, &self.machine.id, id))
            .transpose()?;
        if !self.visible {
            self.visible = true;
            self.state.sidebar = spec.sidebar;
            self.state.inspector = spec.inspector;
            self.state.inspector_tab = desktop_inspector::InspectorTab::Files;
            self.select_destination(target, window, cx);
            return Ok(false);
        }
        let Some(target) = target else {
            ensure!(
                self.state.selected.is_none(),
                "New Chat is no longer selected."
            );
            return Ok(self.home.read(cx).models_ready());
        };
        ensure!(
            self.destination().as_ref() == Some(&target),
            "The selected tab changed during rendering."
        );
        let Some(Content::Chat(_, view)) = self.views.get(&target.pane) else {
            anyhow::bail!("The selected tab does not contain an active conversation.");
        };
        let loading_files = self
            .inspector
            .as_ref()
            .is_some_and(|d| d.view.read(cx).loading_files(cx));
        let chat_ready = view.update(cx, |view, cx| {
            view.prepare_frame(spec.worked, spec.tools, spec.above_bottom, cx)
        })?;
        Ok(!loading_files && chat_ready)
    }
}

fn destination(nav: &Navigation, machine: &str, id: Uuid) -> Result<Destination> {
    let session = one(nav
        .sessions
        .iter()
        .filter(|s| Uuid::try_parse(&s.id).ok() == Some(id)))
    .context("Expected one matching worktree chat.")?;
    ensure!(
        !session.is_archived && session.server_id.as_deref() == Some(machine),
        "The chat is archived or belongs to another machine."
    );
    let workspace = one(nav
        .workspaces
        .iter()
        .filter(|w| session.workspace_id.as_deref() == Some(w.id.as_str())))
    .context("Expected a workspace for the selected chat.")?;
    ensure!(
        !workspace.is_archived
            && workspace.server_id == machine
            && workspace.project_id == session.project_id
            && one(nav.projects.iter().filter(|p| p.id == workspace.project_id))
                .is_some_and(|p| !p.is_bot),
        "Expected an active, ordinary worktree workspace."
    );
    let pane = one(nav.panes.iter().filter(|p| {
        p.workspace_id == workspace.id
            && p.session_id()
                .is_some_and(|v| v.eq_ignore_ascii_case(&session.id))
            && p.resource_server_id.as_deref().is_none_or(|v| v == machine)
    }))
    .context("The chat needs one open local tab.")?;
    ensure!(
        one(nav
            .panes
            .iter()
            .filter(|p| p.id.eq_ignore_ascii_case(&pane.id)))
        .is_some(),
        "Ambiguous tab identity."
    );
    Ok(Destination {
        workspace: workspace.id.clone(),
        pane: pane.id.clone(),
    })
}

fn one<T>(mut matches: impl Iterator<Item = T>) -> Option<T> {
    let first = matches.next()?;
    matches.next().is_none().then_some(first)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn ordinary() -> Navigation {
        serde_json::from_value(json!({
            "eventCursor": 1,
            "checkouts": [],
            "projects": [{"id":"p","name":"Garden","locations":[]}],
            "workspaces": [{"id":"w","serverId":"dev","projectId":"p","name":"Notes",
                "handle":"garden","isArchived":false,"createdAt":"1"}],
            "sessions":[{"id":Uuid::nil(),"serverId":"dev","workspaceId":"w","projectId":"p",
                "title":"Title","harnessId":"test","createdAt":"1"}],
            "panes":[{"id":"page","workspaceId":"w","providerId":"codevisor","paneType":"chat",
                "title":"Tab","resourceKind":"session","resourceId":Uuid::nil(),"revision":1,"createdAt":"1"}]
        })).unwrap()
    }

    #[test]
    fn selection_follows_the_open_tab_without_using_the_primary_chat() {
        let mut nav = ordinary();
        nav.workspaces[0].main_session_id = Some(Uuid::from_u128(1).to_string());
        assert_eq!(destination(&nav, "dev", Uuid::nil()).unwrap().pane, "page");
        assert!(destination(&nav, "dev", Uuid::from_u128(1)).is_err());
        nav.panes.clear();
        assert!(destination(&nav, "dev", Uuid::nil()).is_err());
    }

    #[test]
    fn selection_rejects_foreign_archived_or_duplicate_identifiers() {
        let mut nav = ordinary();
        let check = |nav: &Navigation| assert!(destination(nav, "dev", Uuid::nil()).is_err());
        assert!(destination(&nav, "other", Uuid::nil()).is_err());
        nav.panes[0].resource_server_id = Some("peer".into());
        check(&nav);
        nav.panes[0].resource_server_id = None;
        nav.workspaces[0].is_archived = true;
        check(&nav);
        nav.workspaces[0].is_archived = false;
        nav.projects[0].is_bot = true;
        check(&nav);
        nav.projects[0].is_bot = false;
        nav.sessions.push(nav.sessions[0].clone());
        check(&nav);
        nav.sessions.pop();
        nav.panes.push(nav.panes[0].clone());
        check(&nav);
    }
}
