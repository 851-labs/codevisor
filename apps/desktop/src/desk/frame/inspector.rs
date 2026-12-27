use super::{Desk, Destination, Frame, Side};
use anyhow::{Context as _, Result, ensure};
use desktop_inspector::InspectorTab;
use gpui::{Context, Window};
use gpui_component::WindowExt;

impl Desk {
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
