use super::{Routes, Shell};
use crate::profile::sidebar::projects::{Fleet, Scope};
use gpui::{App, Context};

impl Shell {
    pub(super) fn forget_machine_records(&mut self, device: &str, cx: &mut Context<Self>) {
        self.profile.update(cx, |profile, _| {
            profile
                .preferences
                .sidebar
                .workspace_search_v1
                .forget(device);
            profile.preferences.shared_projects.forget(device);
            profile.save();
        });
        self.stop_project_sync(cx);
    }

    pub(super) fn verified_fleet(&self, cx: &App) -> Option<Fleet<'_>> {
        self.fleet_for(&self.machines.routes, self.machines.access.as_ref()?, cx)
    }

    pub(super) fn fleet_for<'a>(
        &self,
        routes: &'a Routes,
        access: &'a desktop_account::MachineAccess,
        cx: &App,
    ) -> Option<Fleet<'a>> {
        let account = routes
            .account
            .as_deref()
            .filter(|_| !self.resetting && self.cloud.is_some())?;
        let online = self
            .desks
            .iter()
            .filter_map(|entry| {
                let desk = entry.desk.read(cx);
                desk.verified_navigation()?;
                let client = desk.connected_client();
                let device = routes.devices.get(&client.connection_id())?;
                if !routes.approved(desk.machine_id(), &client)
                    || client.verified_server_id() != Some(desk.machine_id())
                    || (client.is_relayed() && !self.owns_relay(device, &client, cx))
                {
                    return None;
                }
                let host = Scope::verified(account, desk.owner(), device, access)?;
                Some((host, (desk.machine().clone(), client)))
            })
            .collect();
        Some(Fleet {
            account,
            access,
            online,
        })
    }
}
