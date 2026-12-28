use super::{Desk, Destination, Frame, Side};
use anyhow::{Context as _, Result, ensure};
use desktop_inspector::InspectorTab;
use gpui::{Context, Window};
use gpui_component::WindowExt;

impl Desk {
    pub(crate) fn apply_frame_display(
        &mut self,
        spec: &Frame,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        ensure!(
            spec.matches_worktree(&self.client) && self.visible && self.offline.is_none(),
            "The frame lost its verified worktree."
        );
        let previous = self.panels;
        self.panels = super::super::panels::Panels::new(window.viewport_size().width.into());
        self.state.sidebar = spec.sidebar;
        self.state.inspector = spec.inspector_tab().is_some();
        self.panels.drawer = if spec.inspector_drawer() {
            Some(Side::Inspector)
        } else if spec.sidebar_drawer {
            Some(Side::Sidebar)
        } else {
            None
        };
        self.update_inspector(window, cx);
        if previous != self.panels {
            self.refresh_palette_workspaces(cx);
        }
        if spec.palette_query.is_some()
            && let Some(picker) = self
                .overlay
                .as_ref()
                .and_then(crate::overlay::Overlay::palette_picker)
                .cloned()
        {
            cx.defer(move |cx| picker.update(cx, crate::picker::Palette::reset_frame_cursor));
        }
        cx.notify();
        Ok(())
    }

    pub(super) fn select_frame_destination(
        &mut self,
        spec: &Frame,
        target: Option<Destination>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let tab = spec.inspector_tab();
        self.state.inspector = tab.is_some();
        if let Some(tab) = tab {
            self.state.inspector_tab = tab;
        }
        self.select_destination(target, window, cx);
        if spec.inspector_drawer() {
            self.panel_visibility(Side::Inspector, true, window, cx);
        }
    }

    pub(super) fn frame_inspector_ready(
        &self,
        spec: &Frame,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let Some(tab) = spec.inspector_tab() else {
            return Ok(!self
                .inspector
                .as_ref()
                .is_some_and(|details| details.view.read(cx).loading_files(cx)));
        };
        let details = self.inspector.as_ref().context("Missing inspector.")?;
        ensure!(
            self.panels.visible(Side::Inspector, &self.state)
                && self.panels.drawer == spec.inspector_drawer().then_some(Side::Inspector)
                && self.state.inspector_tab == tab,
            "The requested inspector tab is not visible."
        );
        if tab == InspectorTab::Files {
            return details.view.read(cx).files_frame_ready(window, cx);
        }

        ensure!(
            spec.matches_worktree(&self.client)
                && details.connection == self.client.connection_id()
                && self.can_use_sidebar(cx)
                && !window.has_active_prompt()
                && !window.has_active_dialog(cx),
            "The worktree Info inspector changed or is obscured."
        );
        let workspace = self.workspace().context("Missing inspector workspace.")?;
        let session = details.session.as_deref();
        if spec.file.is_none() {
            let selected = self.current().and_then(|pane| pane.session_id());
            ensure!(
                selected.is_some() && selected == session,
                "The inspector is not showing the selected chat."
            );
        }
        details
            .view
            .read(cx)
            .info_frame_ready(&self.client, workspace, session, window)
    }
}
