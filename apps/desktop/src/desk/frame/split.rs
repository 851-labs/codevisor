use super::{
    Content, Desk, Destination, Frame, Side, destination, file_destination, one, worktree_pane,
};
use crate::{
    desk::{chats, inspect::FileContext},
    layout::{Direction, Layout, Tree},
};
use anyhow::{Context as _, Result, ensure};
use desktop_chat::BotState;
use desktop_core::navigation::Navigation;
use gpui::{Context, Window};
use uuid::Uuid;

#[cfg(test)]
mod tests;

struct Split {
    primary: Destination,
    right: Destination,
}

impl Desk {
    pub(super) fn open_split_frame(
        &mut self,
        spec: &Frame,
        right: Uuid,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        let split = Split::resolve(&self.nav, &self.machine.id, spec.tab, spec.file, right)?;
        self.sync_layouts();
        let layout = self
            .state
            .layouts
            .get_mut(&split.primary.workspace)
            .context("Missing the selected worktree layout.")?;
        split.install(layout)?;
        self.select_frame_destination(spec, Some(split.primary), window, cx);
        if spec.sidebar {
            self.refresh_sections(cx);
            self.refresh_updates(cx);
        }
        Ok(())
    }

    pub(super) fn split_frame_ready(
        &self,
        spec: &Frame,
        right: Uuid,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let split = Split::resolve(&self.nav, &self.machine.id, spec.tab, spec.file, right)?;
        self.verify_split_selection(spec, &split)?;
        let layout = self
            .layout()
            .context("Missing the selected worktree layout.")?;
        let ready = split.ready(layout, |target| self.split_pane_ready(target, window, cx))?;
        if !ready || (spec.sidebar && self.sections.awaiting_order()) {
            return Ok(false);
        }
        if spec.inspector_drawer() {
            return Ok(true);
        }
        if let Some(focus) = spec.split_focus.get() {
            ensure!(
                focus.is_focused(window),
                "The primary split pane lost focus."
            );
            return Ok(focus.is_rendered(window) && self.focus.contains_focused(window, cx));
        }
        self.focus_current(window, cx);
        let focus = window.focused(cx).context("Missing primary pane focus.")?;
        ensure!(
            focus != self.focus && spec.split_focus.set(focus).is_ok(),
            "The primary split pane could not take focus."
        );
        Ok(false)
    }

    fn verify_split_selection(&self, spec: &Frame, split: &Split) -> Result<()> {
        ensure!(
            self.client.verified_server_id() == Some(self.machine.id.as_str())
                && self.bots.is_none()
                && self.archived_chat.is_none()
                && self.selected_launch().is_none()
                && !self.restoring_selection()
                && self.notice.is_none()
                && self.destination().as_ref() == Some(&split.primary)
                && self.current() == self.nav.pane(&split.primary.pane)
                && self.views.len() == 2,
            "The selected worktree split changed during capture."
        );
        ensure!(
            self.state.sidebar == spec.sidebar
                && self.panels.visible(Side::Sidebar, &self.state) == spec.sidebar_visible()
                && self.panels.drawer == spec.inspector_drawer().then_some(Side::Inspector)
                && self.inspector.is_some() == spec.inspector_tab().is_some(),
            "The split view panels changed during capture."
        );
        if let Some(details) = &self.inspector {
            ensure!(
                details.connection == self.client.connection_id()
                    && FileContext::Inspector.active(self).is_some(),
                "The Files inspector is outside the selected worktree."
            );
        }
        Ok(())
    }

    fn split_pane_ready(
        &self,
        target: &Destination,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let pane = self.nav.pane(&target.pane).context("Missing split pane.")?;
        let Some(session) = pane.session_id() else {
            return self.frame_file_ready(target, false, window, cx);
        };
        let Some(Content::Chat(id, view)) = self.views.get(&target.pane) else {
            anyhow::bail!("The requested split chat is unavailable.");
        };
        let chat = view.read(cx);
        ensure!(
            id == session
                && chat.session_id() == session
                && chat.connection_id() == self.client.connection_id()
                && self.bot_state_on(chat.connection_id(), session, cx) == BotState::Ordinary
                && !chat.has_open_bot_thread(cx),
            "The split chat no longer matches the selected local session."
        );
        view.update(cx, |chat, cx| chat.prepare_frame(None, false, 0, cx))
    }
}

impl Split {
    fn resolve(
        nav: &Navigation,
        machine: &str,
        tab: Option<Uuid>,
        file: Option<Uuid>,
        right: Uuid,
    ) -> Result<Self> {
        let primary = match (tab, file) {
            (Some(id), None) if id != right => chat_target(nav, machine, id)?,
            (None, Some(id)) if id != right => file_target(nav, machine, id)?,
            _ => anyhow::bail!("Choose one distinct primary chat or file tab."),
        };
        let right = file_target(nav, machine, right)?;
        ensure!(
            primary.workspace == right.workspace && !primary.pane.eq_ignore_ascii_case(&right.pane),
            "Choose distinct local panes in the same workspace."
        );
        let ws = nav
            .workspace(&primary.workspace)
            .context("Missing split workspace.")?;
        ensure!(
            !ws.id.trim().is_empty() && !ws.project_id.trim().is_empty(),
            "Missing workspace or project identity for --split-with."
        );
        Ok(Self { primary, right })
    }

    fn install(&self, layout: &mut Layout) -> Result<()> {
        let separate = |target: &Destination| {
            layout
                .tabs
                .iter()
                .any(|tab| matches!(tab, Tree::Leaf(id) if id == &target.pane))
        };
        ensure!(
            separate(&self.primary) && separate(&self.right),
            "The requested split needs two existing tabs."
        );
        layout.group(&self.right.pane, &self.primary.pane, Direction::Right);
        layout.select(&self.primary.pane);
        self.verify_layout(layout)
    }

    fn verify_layout(&self, layout: &Layout) -> Result<()> {
        let Some(Tree::Split {
            direction,
            ratio,
            first,
            second,
        }) = layout.active()
        else {
            anyhow::bail!("The requested split is not visible.");
        };
        ensure!(
            layout.focus == self.primary.pane
                && layout.cards().next().is_none()
                && *direction == Direction::Right
                && *ratio == 0.5
                && matches!(first.as_ref(), Tree::Leaf(id) if id == &self.primary.pane)
                && matches!(second.as_ref(), Tree::Leaf(id) if id == &self.right.pane),
            "The split orientation, size or selection changed."
        );
        Ok(())
    }

    fn ready(
        &self,
        layout: &Layout,
        mut prepare: impl FnMut(&Destination) -> Result<bool>,
    ) -> Result<bool> {
        self.verify_layout(layout)?;
        let primary = prepare(&self.primary)?;
        let right = prepare(&self.right)?;
        Ok(primary && right)
    }
}

fn file_target(nav: &Navigation, machine: &str, id: Uuid) -> Result<Destination> {
    let target = file_destination(nav, machine, id)?;
    ensure!(
        target.pane.eq_ignore_ascii_case(&id.to_string()),
        "Invalid split file pane identity."
    );
    Ok(target)
}

fn chat_target(nav: &Navigation, machine: &str, id: Uuid) -> Result<Destination> {
    let target = destination(nav, machine, id)?;
    let pane = one(nav.panes.iter().filter(|pane| {
        pane.session_id()
            .and_then(|value| Uuid::try_parse(value).ok())
            == Some(id)
    }))
    .context("Ambiguous split chat pane.")?;
    let key = Uuid::try_parse(&pane.id).context("Invalid split chat pane identity.")?;
    ensure!(
        pane.id == target.pane
            && worktree_pane(nav, key)? == pane
            && pane
                .session_id()
                .is_some_and(|session| session.eq_ignore_ascii_case(&id.to_string()))
            && chats::started(nav, machine, pane),
        "Expected an active local chat for --split-with."
    );
    Ok(target)
}
