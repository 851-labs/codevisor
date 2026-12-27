use super::{Content, Desk, Destination, Frame, FrameDraft, Side, one};
use crate::desk::selection::bot_workspace;
use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::Navigation;
use gpui::{Context, Window};
use uuid::Uuid;

impl Desk {
    pub(super) fn bot_conversation_ready(
        &mut self,
        spec: &Frame,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let sidebar = self.bot_sidebar.read(cx);
        let Some(bot) = sidebar.destinations().next() else {
            ensure!(
                spec.thread.is_none(),
                "--thread requires an active bot in this worktree."
            );
            ensure!(
                !spec.has_draft(),
                "A Bots draft requires an active bot in this worktree."
            );
            ensure!(
                self.state.selected.is_none() && self.views.is_empty(),
                "The Bots home changed while loading."
            );
            return Ok(true);
        };
        ensure!(
            self.machine.id == bot.machine_id
                && self.client.connection_id() == bot.connection
                && !bot.is_archived,
            "Expected an active local bot."
        );
        let target = verified_home(&self.nav, bot.machine_id, bot.session_id)?;
        if self.state.selected.is_none() {
            ensure!(self.views.is_empty(), "Another workspace was opened.");
            self.sync_layouts();
            self.select_frame_destination(spec, Some(target), window, cx);
            if spec.sidebar_drawer {
                self.panel_visibility(Side::Sidebar, true, window, cx);
            }
            return Ok(false);
        }
        ensure!(
            self.destination().as_ref() == Some(&target)
                && self.views.len() == 1
                && self
                    .workspace()
                    .and_then(|ws| sidebar.selected_home(ws))
                    .is_some_and(|selected| {
                        selected.id == bot.id
                            && selected.session_id == bot.session_id
                            && selected.connection == bot.connection
                    }),
            "The current bot no longer matches the local conversation."
        );
        let Some(Content::Chat(session, view)) = self.views.get(&target.pane) else {
            anyhow::bail!("Expected a bot conversation.");
        };
        ensure!(
            session == bot.session_id
                && view.read(cx).session_id() == bot.session_id
                && view.read(cx).connection_id() == bot.connection,
            "Bot session changed during capture."
        );
        if let Some(thread) = spec.thread {
            let bot_id = bot.id.to_owned();
            let ready = view.update(cx, |chat, cx| {
                chat.prepare_bot_thread_frame(&bot_id, thread, &spec.thread_reader, window, cx)
            })?;
            ensure!(
                !ready || self.thread(cx).as_ref() == Some(view),
                "The requested thread is no longer in the selected bot conversation."
            );
            return Ok(ready);
        }
        if (!spec.sidebar_visible() || spec.sidebar_drawer)
            && !self.bot_sidebar.update(cx, |sidebar, cx| {
                sidebar.frame_portrait_ready(&self.machine.id, session, cx)
            })
        {
            return Ok(false);
        }
        view.update(cx, |chat, cx| chat.prepare_bot_frame(cx))
    }

    pub(super) fn bot_draft_ready(
        &self,
        draft: Option<&mut FrameDraft<'_>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let Some(draft) = draft else {
            return Ok(true);
        };
        let Some(Content::Chat(_, view)) = one(self.views.values()) else {
            anyhow::bail!("Expected a single bot conversation for the draft.");
        };
        let store = &self.profile.read(cx).drafts;
        ensure!(
            store.memory_only(),
            "Expected an isolated frame draft store."
        );
        let directory = store.attachments.clone();
        view.update(cx, |chat, cx| {
            chat.prepare_bot_frame_draft(draft, &directory, window, cx)
        })
    }
}

pub(super) fn verified_home(nav: &Navigation, machine: &str, id: &str) -> Result<Destination> {
    let target = bot_workspace(nav, machine, id).context("Expected one active bot home.")?;
    let workspace = one(nav
        .workspaces
        .iter()
        .filter(|w| w.id.eq_ignore_ascii_case(&target.workspace)))
    .context("Ambiguous bot workspace.")?;
    let pane = one(nav
        .panes
        .iter()
        .filter(|p| p.id.eq_ignore_ascii_case(&target.pane)))
    .context("Ambiguous bot pane.")?;
    let uuid = Uuid::try_parse(id).context("Invalid bot session identity.")?;
    let session = one(nav
        .sessions
        .iter()
        .filter(|s| Uuid::try_parse(&s.id).ok() == Some(uuid)))
    .context("Expected one bot session.")?;
    ensure!(
        one(nav
            .projects
            .iter()
            .filter(|p| p.id.eq_ignore_ascii_case(&workspace.project_id)))
        .is_some_and(|p| p.is_bot)
            && !session.is_archived
            && session.server_id.as_deref() == Some(machine)
            && session.workspace_id.as_ref() == Some(&workspace.id)
            && session.project_id == workspace.project_id
            && pane.session_id() == Some(id)
            && pane
                .resource_server_id
                .as_deref()
                .is_none_or(|server| server == machine),
        "The selected chat is not an active local bot conversation."
    );
    Ok(target)
}
