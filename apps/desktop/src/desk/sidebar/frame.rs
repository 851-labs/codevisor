use super::{Action, Desk, Id, Listing, Row, TabIndex, groups::Entry};
use crate::profile::ServerState;
use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::{Navigation, Pane, Workspace};
use gpui::{App, Context, Window};

struct ArchiveTab<'a> {
    workspace: &'a Workspace,
    selected: bool,
}

impl Desk {
    pub(in crate::desk) fn select_archive_tab(
        &mut self,
        pane: &Pane,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        self.state.collapsed.remove(&Id::Archive.key());
        let all = self.workspace_listing(Some(self.nav.workspaces.len()), cx);
        let tab = archive_tab(&all, &self.nav, &self.state, pane)?;
        let row = Row::new(self.client.connection_id(), tab.workspace, Some(pane));
        row.perform(Action::Select { keep: false }, self, window, cx);
        ensure!(
            self.current() == Some(pane),
            "The sidebar did not select the requested archived tab."
        );
        if self.docked_sidebar() {
            self.load_sections(cx);
            self.refresh_updates(cx);
        }
        Ok(())
    }

    pub(in crate::desk) fn archive_sidebar_ready(&self, pane: &Pane, cx: &App) -> Result<bool> {
        let tab = archive_tab(&self.listing(cx), &self.nav, &self.state, pane)?;
        ensure!(tab.selected, "The selected archived sidebar tab changed.");
        Ok(!self.docked_sidebar()
            || (!self.sections.awaiting_order()
                && self.sections.reveal.selected_visible(&self.sections.scroll)))
    }
}

fn archive_tab<'a>(
    listing: &Listing<'a>,
    nav: &'a Navigation,
    state: &ServerState,
    pane: &Pane,
) -> Result<ArchiveTab<'a>> {
    let group = listing
        .groups
        .iter()
        .find(|group| group.id == Id::Archive)
        .context("The worktree has no archived workspaces.")?;
    let (workspace, focused) = listing
        .visible_rows(group)
        .find_map(|row| match row.entry {
            Entry::Workspace(ws) if ws.id == pane.workspace_id => Some((ws, row.selected)),
            _ => None,
        })
        .context("The archived workspace is unavailable in the sidebar.")?;
    let tabs = TabIndex::new(nav).tabs(workspace, state.layouts.get(&workspace.id));
    let selected = if tabs.main == Some(pane) {
        tabs.main_selected(focused)
    } else {
        let tab = tabs
            .side
            .iter()
            .find(|tab| tab.pane == pane)
            .context("The archived pane has no tab in this workspace.")?;
        focused && tab.selected
    };
    Ok(ArchiveTab {
        workspace,
        selected,
    })
}
