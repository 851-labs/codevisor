use super::{Desk, Frame, Side};
use crate::{
    profile::sidebar::{Owner, Route},
    shell::Routes,
};
use anyhow::{Result, ensure};
use desktop_core::{
    Client,
    navigation::{Machine, Navigation},
};
use gpui::{Context, Task, Window};

impl Desk {
    pub(crate) fn begin_snapshot_frame(
        &mut self,
        spec: &Frame,
        nav: Navigation,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<()> {
        ensure!(
            spec.uses_snapshot()
                && spec.matches_worktree(&self.client)
                && self.loading
                && !self.visible
                && self.bots.is_none(),
            "Expected a fresh read-only worktree window."
        );
        self._feed = Task::ready(());
        self.routes = worktree_routes(&self.client, &self.machine)?;
        self.nav = nav;
        self.loading = false;
        self.verify_frame_snapshot(spec)?;

        if spec.bots {
            self.publish_bot_navigation(cx);
            self.configure_mode(true, window, cx);
        }
        self.visible = true;
        self.state.sidebar = spec.sidebar;
        self.state.inspector = false;
        if let Some(id) = spec.archive {
            return self.open_archive_frame(id, window, cx);
        }
        if let Some(image) = &spec.open_image {
            self.open_image_frame(spec, image, window, cx)?;
        } else if let Some(right) = spec.file_layout() {
            self.open_split_frame(spec, right, window, cx)?;
        } else if let Some(tab) = spec.tab_layout() {
            self.open_new_tab_frame(spec, tab, window, cx)?;
        } else {
            self.select_destination(None, window, cx);
            if spec.sidebar_drawer {
                self.panel_visibility(Side::Sidebar, true, window, cx);
            }
            return Ok(());
        }
        if spec.sidebar {
            self.refresh_sections(cx);
            self.refresh_updates(cx);
        }
        Ok(())
    }

    pub(super) fn verify_frame_snapshot(&self, spec: &Frame) -> Result<()> {
        ensure!(
            spec.matches_worktree(&self.client)
                && self.owner
                    == Owner::for_connection(&self.machine, &self.client, Route::Development)
                && self.peers.is_empty()
                && single_worktree(&self.routes, &self.client, &self.machine)
                && !self.loading
                && self.offline.is_none(),
            "The worktree changed or disconnected."
        );
        Ok(())
    }
}

pub(super) fn worktree_routes(client: &Client, machine: &Machine) -> Result<Routes> {
    ensure!(
        client.is_worktree_preview()
            && client.verified_server_id() == Some(machine.id.as_str())
            && client.machine_scope(machine).is_some(),
        "Expected the verified worktree machine."
    );
    Ok(Routes {
        local: Some(client.clone()),
        peers: vec![(machine.id.clone(), client.clone())],
        ..Default::default()
    })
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
    fn frames_route_only_the_bound_read_only_worktree_installation() {
        let mut machine: Machine = serde_json::from_value(json!({
            "id":"dev", "machineId":"installation", "name":"Studio", "version":"1", "platform":"linux"
        })).unwrap();
        let preview = Client::read_only_worktree(1375, 27, "boot".into()).unwrap();
        assert!(worktree_routes(&preview, &machine).is_err());
        preview.bind_local(&machine).unwrap();
        let routes = worktree_routes(&preview, &machine).unwrap();
        assert_eq!(routes.peers.len(), 1);
        assert!(routes.approved("dev", &preview));
        assert!(routes.lookup("dev").unwrap().is_worktree_preview());
        assert_eq!(
            routes.local.unwrap().connection_id(),
            preview.connection_id()
        );

        let writable = Client::worktree(1375, 27, "boot".into()).unwrap();
        writable.bind_local(&machine).unwrap();
        assert!(worktree_routes(&writable, &machine).is_err());
        machine.machine_id = Some("replacement".into());
        assert!(worktree_routes(&preview, &machine).is_err());
    }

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
