use super::{Desk, Frame, Side, worktree_routes};
use crate::{
    profile::sidebar::{Owner, Route},
    shell::Routes,
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::{
    Client,
    navigation::{Machine, Navigation},
};
use gpui::{Context, Task, Window};
use gpui_component::WindowExt;

impl Desk {
    pub(crate) fn begin_bots_frame(
        &mut self,
        spec: &Frame,
        nav: Navigation,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        self._feed = Task::ready(());
        ensure!(
            spec.bots
                && spec.matches_worktree(&self.client)
                && self.loading
                && !self.visible
                && self.bots.is_none(),
            "Bots requires a fresh read-only worktree window."
        );
        self.routes = worktree_routes(&self.client, &self.machine)?;
        self.nav = nav;
        self.loading = false;
        self.publish_bot_navigation(cx);
        self.configure_mode(true, window, cx);
        self.visible = true;
        self.state.sidebar = spec.sidebar;
        self.state.inspector = false;
        self.select_destination(None, window, cx);
        if spec.sidebar_drawer {
            self.panel_visibility(Side::Sidebar, true, window, cx);
        }
        Ok(())
    }

    pub(crate) fn bots_frame_ready(
        &mut self,
        spec: &Frame,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        ensure!(
            spec.matches_worktree(&self.client)
                && self.owner
                    == Owner::for_connection(&self.machine, &self.client, Route::Development)
                && self.peers.is_empty()
                && single_worktree(&self.routes, &self.client, &self.machine)
                && !self.loading
                && self.offline.is_none(),
            "The Bots worktree changed or disconnected."
        );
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
                && self.notice.is_none()
                && self.can_use_sidebar(cx)
                && !window.has_active_prompt()
                && !window.has_active_dialog(cx),
            "The Bots view is no longer active or is obscured."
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
        if !self.reload.is_closed() || !self.focus.is_rendered(window) {
            return Ok(false);
        }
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

fn single_worktree(routes: &Routes, client: &Client, machine: &Machine) -> bool {
    client.is_worktree_preview()
        && client.matches_server(&machine.id, machine.machine_id.as_deref(), None)
        && routes
            .local
            .as_ref()
            .is_some_and(|local| local.connection_id() == client.connection_id())
        && routes.peers.len() == 1
        && routes.approved(&machine.id, client)
        && routes.devices.is_empty()
        && routes.access.is_none()
        && routes.account.is_none()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn both_routes_must_keep_the_exact_verified_connection_and_installation() {
        let mut machine: Machine = serde_json::from_value(json!({
            "id":"dev", "machineId":"installation", "name":"Studio", "version":"1", "platform":"linux"
        })).unwrap();
        let connect = || {
            let client = Client::read_only_worktree(1375, 27, "boot".into()).unwrap();
            client.bind_local(&machine).unwrap();
            client
        };
        let client = connect();
        let routes = worktree_routes(&client, &machine).unwrap();
        assert!(single_worktree(&routes, &client, &machine));
        let replacement = connect();
        assert!(!single_worktree(&routes, &replacement, &machine));

        let mut changed = routes.clone();
        changed.local = Some(replacement.clone());
        assert!(!single_worktree(&changed, &client, &machine));
        changed = routes.clone();
        changed.peers[0].1 = replacement.clone();
        assert!(!single_worktree(&changed, &client, &machine));
        changed = routes.clone();
        changed.peers.push(("peer".into(), replacement));
        assert!(!single_worktree(&changed, &client, &machine));

        machine.machine_id = Some("replacement".into());
        assert!(!single_worktree(&routes, &client, &machine));
    }
}
