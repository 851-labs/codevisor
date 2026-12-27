use super::{Client, Identity, Ordering, ProjectRoutes, SettingsPane, SettingsTab};
use desktop_core::{ConnectionId, navigation::Machine};
use gpui::Context;

impl ProjectRoutes {
    fn set_local(&mut self, source: Option<(Client, &Machine)>) -> bool {
        let source = source.filter(|(client, machine)| client.is_local_installation(machine));
        if source.as_ref().map(|(client, _)| client.connection_id())
            == self.local.as_ref().map(Client::connection_id)
        {
            return false;
        }
        self.snapshot.revoked.store(true, Ordering::Release);
        *self = Self::default();
        if let Some((client, machine)) = source {
            self.source.get_or_init(|| Identity {
                id: machine.id.clone(),
                machine_id: machine.machine_id.clone().unwrap_or_default(),
            });
            self.local = Some(client);
        }
        true
    }
}

impl SettingsPane {
    pub fn set_local_projects(
        &mut self,
        source: Option<(Client, &Machine)>,
        cx: &mut Context<Self>,
    ) {
        if self.machine.is_some() || !self.project_routes.set_local(source) {
            return;
        }
        self.history.forget_projects();
        if self.current_tab() == SettingsTab::Projects {
            self.reset_page();
            self.reload(cx);
        }
        cx.notify();
    }

    pub(crate) fn projects_client(&self) -> Option<&Client> {
        self.client().or(self.project_routes.local.as_ref())
    }

    pub(crate) fn local_project_connection(&self) -> Option<ConnectionId> {
        if self.current_tab() != SettingsTab::Projects || self.machine.is_some() {
            return None;
        }
        self.project_routes
            .local
            .as_ref()
            .map(Client::connection_id)
    }
}

#[cfg(test)]
mod tests {
    use super::{Client, Machine, ProjectRoutes};

    fn setup(id: &str) -> (Client, Machine) {
        let platform = match std::env::consts::OS {
            "macos" => "darwin",
            "windows" => "win32",
            os => os,
        };
        let machine = Machine {
            id: "host".into(),
            machine_id: Some(id.into()),
            name: "Local".into(),
            platform: platform.into(),
            version: "1".into(),
            icon: None,
            features: vec![],
        };
        let client = Client::new("http://127.0.0.1:6100", None).unwrap();
        client.bind_local(&machine).unwrap();
        (client, machine)
    }

    #[test]
    fn replacing_the_same_address_invalidates_open_project_actions() {
        let (first, machine) = setup("installation");
        let mut routes = ProjectRoutes::default();
        assert!(routes.set_local(Some((first.clone(), &machine))));
        let pending = routes.clone();
        assert!(!routes.set_local(Some((first.clone(), &machine))));
        assert!(pending.check().is_ok());
        let (next, other) = setup("replacement");
        assert!(routes.set_local(Some((next.clone(), &other))));
        assert!(pending.check().is_err());
        assert_eq!(routes.source.get().unwrap().machine_id, "replacement");
        assert!(routes.snapshot.peers.is_empty());
        assert_eq!(
            routes.local.as_ref().unwrap().connection_id(),
            next.connection_id()
        );
        let retry = routes.clone();
        assert!(routes.set_local(None));
        assert!(retry.check().is_err());
        assert!(routes.local.is_none());
    }

    #[test]
    fn a_reused_id_or_unverified_host_cannot_unlock_projects() {
        let (client, machine) = setup("verified");
        let mut routes = ProjectRoutes::default();
        let (_, different) = setup("different");
        let unbound = Client::new("http://127.0.0.1:6100", None).unwrap();
        let bridge = Client::remote("http://127.0.0.1:6101", "test".into()).unwrap();
        assert!(!routes.set_local(Some((bridge, &machine))));
        assert!(!routes.set_local(Some((unbound, &machine))));
        assert!(!routes.set_local(Some((client, &different))));
        assert!(routes.local.is_none());
        assert!(routes.source.get().is_none());
    }
}
