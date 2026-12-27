use super::{Desk, Frame, Side};
use anyhow::{Context as _, Result, ensure};
use gpui::{Context, Window};

impl Desk {
    pub(super) fn bots_frame_ready(
        &mut self,
        spec: &Frame,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        let bots = self.bots.as_ref().context("Bots is no longer open.")?;
        let navigation = self
            .bot_navigation
            .as_ref()
            .context("Missing verified bot navigation.")?;
        let showing_info = spec.info && self.state.selected.is_some();
        let drawer = if showing_info && spec.inspector_drawer() {
            Some(Side::Inspector)
        } else {
            spec.sidebar_drawer.then_some(Side::Sidebar)
        };
        ensure!(
            bots.sidebar == self.bot_sidebar
                && self.selected_launch().is_none()
                && !self.restoring_selection()
                && self.inspector.is_some() == showing_info
                && self.notice.is_none(),
            "The Bots view is no longer active."
        );
        ensure!(
            self.state.sidebar == spec.sidebar
                && self.panels.drawer == drawer
                && self.panels.visible(Side::Sidebar, &self.state) == spec.sidebar_visible(),
            "The Bots sidebar changed during capture."
        );
        let sidebar = bots.sidebar.read(cx);
        let Some(count) =
            sidebar.frame_roster_len(&self.client, &self.machine, navigation, &bots.home)?
        else {
            return Ok(false);
        };
        ensure!(
            !spec.info || sidebar.destinations().next().is_some(),
            "--info requires an active bot in this worktree."
        );
        if count == 0
            && !bots
                .home
                .update(cx, |home, cx| home.frame_crew_ready(window, cx))
        {
            return Ok(false);
        }
        if !bots.sidebar.update(cx, |sidebar, cx| {
            sidebar.frame_list_ready(spec.sidebar_visible(), window, cx)
        }) {
            return Ok(false);
        }
        self.bot_conversation_ready(spec, window, cx)
    }
}
