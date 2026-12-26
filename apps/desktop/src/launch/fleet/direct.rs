use super::{ChatMachines, ConnectionId, Context, Launcher, Menu, run};

impl Launcher {
    pub(super) fn direct_catalog(&self) -> Option<ConnectionId> {
        if self.fleet.can_connect()
            || self.client.is_relayed()
            || self.client.is_runner()
            || self.draft.target.pane().is_some()
            || self.draft.slot.is_some()
            || self.draft.machine != self.draft.owner
            || self.client.verified_server_id() != Some(&self.draft.owner)
        {
            return None;
        }
        let route = self.fleet.route(&self.draft.owner)?;
        let connection = route.client.connection_id();
        (self.connection() == Some(connection)).then_some(connection)
    }

    pub(super) fn refresh_direct_profiles(&mut self, cx: &mut Context<Self>) {
        self.fleet.loading = None;
        if let Some(connection) = self.direct_catalog() {
            let client = self.client.clone();
            let reason = self.sandbox_connection_required();
            self.fleet.loading = Some(run(
                cx,
                async move { ChatMachines::direct_profiles(&client, reason).await },
                move |this, result, cx| {
                    this.fleet.loading = None;
                    if this.direct_catalog() != Some(connection) {
                        return;
                    }
                    let mut catalog = this.fleet.fallback(&this.draft.owner);
                    match result {
                        Ok(profiles) => catalog.profiles = profiles,
                        Err(_)
                            if matches!(this.menu, Some(Menu::Machine(_)))
                                || this.draft.sandbox.is_some() =>
                        {
                            catalog.warnings.push(
                                "Couldn’t load sandbox profiles. Refresh to try again.".into(),
                            );
                        }
                        Err(_) => {}
                    }
                    this.fleet.catalog = catalog;
                    this.refresh_machine_picker(cx);
                },
            ));
        } else {
            self.fleet.catalog = self.fleet.fallback(&self.draft.owner);
        }
        self.refresh_machine_picker(cx);
    }
}
