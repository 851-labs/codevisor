use super::{super::sandboxes::Endpoint, Shell};
use desktop_core::ConnectionId;
use desktop_machines::{CloudSession, WorkspaceGuest, WorkspaceSandbox};
use gpui::{App, Context, Task};
use std::rc::Rc;

#[derive(Default)]
pub(in crate::shell::machines) struct Catalog {
    current: Option<Rc<Scope>>,
    loading: Option<Task<()>>,
    pub(super) offers: Vec<WorkspaceSandbox>,
    invalidate: bool,
}

struct Scope {
    account: String,
    cloud: CloudSession,
    devices: Vec<(ConnectionId, String)>,
    guests: Vec<WorkspaceGuest>,
}

impl Scope {
    fn matches(&self, other: &Self) -> bool {
        self.account == other.account
            && self.cloud.same_session(&other.cloud)
            && self.devices == other.devices
            && self.guests == other.guests
    }
}

impl Catalog {
    pub(in crate::shell::machines) fn invalidate(&mut self) {
        self.invalidate = true;
    }

    fn begin(&mut self, scope: Option<Scope>) -> Option<Rc<Scope>> {
        let Some(scope) = scope else {
            *self = Self::default();
            return None;
        };
        let same = self.current.as_ref().is_some_and(|old| old.matches(&scope));
        if same && !self.invalidate {
            return None;
        }
        if !same {
            self.offers.clear();
        }
        self.invalidate = false;
        let scope = Rc::new(scope);
        self.current = Some(scope.clone());
        Some(scope)
    }

    fn receive(
        &mut self,
        scope: &Rc<Scope>,
        offers: anyhow::Result<Vec<WorkspaceSandbox>>,
    ) -> bool {
        if !self
            .current
            .as_ref()
            .is_some_and(|current| Rc::ptr_eq(current, scope))
        {
            return false;
        }
        self.loading = None;
        self.offers = offers.unwrap_or_default();
        if self.offers.len() < scope.guests.len() {
            self.invalidate = true;
        }
        true
    }
}

impl Shell {
    fn guest_scope(&self, endpoints: &[Endpoint], cx: &App) -> Option<Scope> {
        if self.resetting
            || endpoints.is_empty()
            || self.machines.access.as_ref()?.sandboxes.is_empty()
        {
            return None;
        }
        let view = self.account.as_ref()?.read(cx);
        let account = view.selection_scope()?;
        let cloud = &self.cloud.as_ref()?.machines;
        let connected = self.connected_bot_owners(cx);
        let scope = self.bot_access(Some(&account), &connected);
        let lists = &self.profile.read(cx).preferences.sidebar.bot_lists_v1;
        let guests = lists.guests(&scope, |device| {
            view.registered_key(device).map(str::to_owned)
        });
        if guests.is_empty() {
            return None;
        }
        let devices = endpoints
            .iter()
            .map(|(_, client, device)| (client.connection_id(), device.clone()))
            .collect();
        Some(Scope {
            account,
            cloud: cloud.clone(),
            guests,
            devices,
        })
    }

    pub(in crate::shell::machines) fn configure_guest_bots(
        &mut self,
        endpoints: Vec<Endpoint>,
        cx: &mut Context<Self>,
    ) {
        let next = self.guest_scope(&endpoints, cx);
        let Some(scope) = self.machines.bot_guests.begin(next) else {
            return;
        };
        let load = WorkspaceSandbox::load(scope.cloud.clone(), endpoints, scope.guests.clone());
        self.machines.bot_guests.loading =
            Some(desktop_ui::run(cx, load, move |shell, result, cx| {
                if shell.machines.bot_guests.receive(&scope, result) {
                    shell.publish_saved_bots(cx);
                }
            }));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scope(session: &str) -> Scope {
        Scope {
            account: "account".into(),
            cloud: CloudSession::new("https://example.org", session).unwrap(),
            guests: Vec::new(),
            devices: Vec::new(),
        }
    }

    #[test]
    fn stale_sandbox_inventory_cannot_publish_on_refresh_sign_out_or_session_replacement() {
        let mut catalog = Catalog::default();
        let first = catalog.begin(Some(scope("first"))).unwrap();
        assert!(catalog.begin(Some(scope("first"))).is_none());
        catalog.invalidate();
        let next = catalog.begin(Some(scope("first"))).unwrap();
        assert!(!catalog.receive(&first, Ok(vec![])));
        let login = catalog.begin(Some(scope("second"))).unwrap();
        assert!(!catalog.receive(&next, Ok(vec![])));
        assert!(catalog.receive(&login, Ok(vec![])));
        catalog.begin(None);
        assert!(!catalog.receive(&login, Ok(vec![])));
    }
}
