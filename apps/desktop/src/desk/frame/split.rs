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
        self.verify_layout_selection(spec, &split.primary, 2)?;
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
        self.frame_pane_focus(spec, window, cx)
    }

    pub(super) fn frame_pane_focus(
        &self,
        spec: &Frame,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        if let Some(focus) = spec.pane_focus.get() {
            ensure!(focus.is_focused(window), "The selected pane lost focus.");
            return Ok(focus.is_rendered(window) && self.focus.contains_focused(window, cx));
        }
        self.focus_current(window, cx);
        let focus = window.focused(cx).context("Missing selected pane focus.")?;
        ensure!(
            focus != self.focus && spec.pane_focus.set(focus).is_ok(),
            "The selected pane could not take focus."
        );
        Ok(false)
    }

    pub(super) fn verify_layout_selection(
        &self,
        spec: &Frame,
        selected: &Destination,
        views: usize,
    ) -> Result<()> {
        ensure!(
            self.client.verified_server_id() == Some(self.machine.id.as_str())
                && self.bots.is_none()
                && self.archived_chat.is_none()
                && self.selected_launch().is_none()
                && !self.restoring_selection()
                && self.notice.is_none()
                && self.destination().as_ref() == Some(selected)
                && self.current() == self.nav.pane(&selected.pane)
                && self.views.len() == views,
            "The selected worktree layout changed during capture."
        );
        ensure!(
            self.state.sidebar == spec.sidebar
                && self.panels.visible(Side::Sidebar, &self.state) == spec.sidebar_visible()
                && self.panels.drawer == spec.inspector_drawer().then_some(Side::Inspector)
                && self.inspector.is_some() == spec.inspector_tab().is_some(),
            "The worktree panels changed during capture."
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

    pub(super) fn split_pane_ready(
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
        ensure!(
            tab != Some(right) && file != Some(right),
            "Choose one distinct primary chat or file tab."
        );
        let primary = layout_target(nav, machine, tab, file)?;
        let right = file_target(nav, machine, right)?;
        ensure!(
            primary.workspace == right.workspace && !primary.pane.eq_ignore_ascii_case(&right.pane),
            "Choose distinct local panes in the same workspace."
        );
        Ok(Self { primary, right })
    }

    fn install(&self, layout: &mut Layout) -> Result<()> {
        ensure!(
            separate_tab(layout, &self.primary.pane) && separate_tab(layout, &self.right.pane),
            "The requested split needs two existing tabs."
        );
        layout.group(&self.right.pane, &self.primary.pane, Direction::Right);
        layout.select(&self.primary.pane);
        self.verify_layout(layout)
    }

    fn verify_layout(&self, layout: &Layout) -> Result<()> {
        ensure!(
            layout.focus == self.primary.pane,
            "The primary split pane is no longer selected."
        );
        verify_pair(
            layout,
            &self.primary.pane,
            &self.right.pane,
            Direction::Right,
        )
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

pub(super) fn separate_tab(layout: &Layout, pane: &str) -> bool {
    layout
        .tabs
        .iter()
        .any(|tab| matches!(tab, Tree::Leaf(id) if id == pane))
}

pub(super) fn verify_pair(
    layout: &Layout,
    primary: &str,
    other: &str,
    expected: Direction,
) -> Result<()> {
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
        layout.cards().next().is_none()
            && *direction == expected
            && *ratio == 0.5
            && matches!(first.as_ref(), Tree::Leaf(id) if id == primary)
            && matches!(second.as_ref(), Tree::Leaf(id) if id == other),
        "The split orientation, size or panes changed."
    );
    Ok(())
}

pub(super) fn layout_target(
    nav: &Navigation,
    machine: &str,
    tab: Option<Uuid>,
    file: Option<Uuid>,
) -> Result<Destination> {
    let primary = match (tab, file) {
        (Some(id), None) => chat_target(nav, machine, id)?,
        (None, Some(id)) => file_target(nav, machine, id)?,
        _ => anyhow::bail!("Choose one primary chat or file tab."),
    };
    let ws = nav
        .workspace(&primary.workspace)
        .context("Missing worktree workspace.")?;
    ensure!(
        !ws.id.trim().is_empty() && !ws.project_id.trim().is_empty(),
        "Missing workspace or project identity for the selected tab."
    );
    Ok(primary)
}

fn file_target(nav: &Navigation, machine: &str, id: Uuid) -> Result<Destination> {
    let target = file_destination(nav, machine, id)?;
    ensure!(
        target.pane.eq_ignore_ascii_case(&id.to_string()),
        "Invalid local file pane identity."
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
    .context("Ambiguous local chat pane.")?;
    let key = Uuid::try_parse(&pane.id).context("Invalid local chat pane identity.")?;
    ensure!(
        pane.id == target.pane
            && worktree_pane(nav, key)? == pane
            && pane
                .session_id()
                .is_some_and(|session| session.eq_ignore_ascii_case(&id.to_string()))
            && chats::started(nav, machine, pane),
        "Expected an active local chat."
    );
    Ok(target)
}
