use super::{Desk, Frame, Side, ordinary_workspace, worktree_chat, worktree_pane};
use crate::desk::archived::has_history;
use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::{Navigation, Pane, Workspace};
use gpui::{Context, Window};
use uuid::Uuid;

#[cfg(test)]
mod tests;

struct ArchiveTarget<'a> {
    pane: &'a Pane,
    history: Option<&'a str>,
}

impl Desk {
    pub(super) fn open_archive_frame(
        &mut self,
        id: Uuid,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        let pane = ArchiveTarget::resolve(&self.nav, &self.machine.id, id)?
            .pane
            .clone();
        self.sync_layouts();
        self.select_archive_tab(&pane, window, cx)
    }

    pub(super) fn archive_frame_ready(
        &self,
        spec: &Frame,
        id: Uuid,
        window: &Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let target = ArchiveTarget::resolve(&self.nav, &self.machine.id, id)?;
        ensure!(
            self.archived()
                && self.can_read_archive(cx)
                && self.state.selected.as_ref() == Some(&target.pane.workspace_id)
                && self.current() == Some(target.pane)
                && self
                    .layout()
                    .and_then(|layout| layout.active())
                    .is_some_and(|tab| tab.contains(&target.pane.id)),
            "The requested archived pane is no longer selected."
        );
        ensure!(
            self.bots.is_none()
                && self.views.is_empty()
                && self.selected_launch().is_none()
                && !self.restoring_selection()
                && self.notice.is_none()
                && self.inspector.is_none()
                && self.panels.drawer.is_none()
                && self.state.sidebar == spec.sidebar
                && self.panels.visible(Side::Sidebar, &self.state) == spec.sidebar_visible(),
            "The archived workspace view changed during capture."
        );
        if !self.archive_sidebar_ready(target.pane, cx)? {
            return Ok(false);
        }
        match (target.history, &self.archived_chat) {
            (None, None) => Ok(true),
            (Some(session), Some(chat)) => chat.transcript.update(cx, |reader, cx| {
                reader.prepare_archive_frame(&self.client, session, window, cx)
            }),
            _ => anyhow::bail!("The archived transcript does not match the selected tab."),
        }
    }
}

impl<'a> ArchiveTarget<'a> {
    fn resolve(nav: &'a Navigation, machine: &str, id: Uuid) -> Result<Self> {
        let pane = worktree_pane(nav, id)?;
        ensure!(
            pane.provider_id == "codevisor"
                && pane.id.eq_ignore_ascii_case(&id.to_string())
                && pane
                    .resource_server_id
                    .as_deref()
                    .is_none_or(|owner| owner == machine),
            "Choose a local Codevisor archive pane."
        );
        let workspace = ordinary_workspace(nav, machine, &pane.workspace_id)?;
        ensure!(
            workspace.is_archived
                && !workspace.id.trim().is_empty()
                && !workspace.project_id.trim().is_empty(),
            "Choose a pane from an archived workspace."
        );
        let history = archive_history(nav, workspace, pane)?;
        Ok(Self { pane, history })
    }
}

fn archive_history<'a>(
    nav: &'a Navigation,
    ws: &Workspace,
    pane: &Pane,
) -> Result<Option<&'a str>> {
    if pane.pane_type != "chat" {
        ensure!(
            pane.resource_kind.as_deref() != Some("session"),
            "Only a chat pane can reference a session."
        );
        return Ok(None);
    }

    let resource = pane
        .session_id()
        .context("Missing archived chat identity.")?;
    let id = Uuid::try_parse(resource).context("Invalid archived chat identity.")?;
    let session = worktree_chat(nav, id)?;
    ensure!(
        session.id.eq_ignore_ascii_case(resource)
            && session.is_archived
            && session.server_id.as_deref() == Some(&ws.server_id)
            && session.workspace_id.as_ref() == Some(&ws.id)
            && session.project_id == ws.project_id,
        "The chat does not belong to this archived workspace."
    );
    Ok(has_history(session).then_some(session.id.as_str()))
}
