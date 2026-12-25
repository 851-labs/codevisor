use crate::{MachineEvent, MachinesPane, Page};
use desktop_core::ConnectionId;
use desktop_ui::LocalNetwork;
use gpui::Context;

#[derive(Default, Debug, PartialEq, Eq, Clone, Copy)]
pub(crate) enum ServerStatus {
    #[default]
    Normal,
    Denied,
    Unconfirmed,
}

impl ServerStatus {
    pub(crate) fn permission(denied: bool) -> Self {
        if denied { Self::Denied } else { Self::Normal }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Target {
    network: LocalNetwork,
    local: Option<ConnectionId>,
}

impl Target {
    pub(crate) fn current(self, pane: &MachinesPane) -> bool {
        self == pane.network_target() && matches!(pane.page, Page::Main) && !pane.sandboxes
    }

    pub(crate) fn check_permission(self, status: ServerStatus) -> bool {
        self.local.is_some()
            && self.network.choice == Some(true)
            && status != ServerStatus::Unconfirmed
    }

    pub(crate) fn observe(
        self,
        latest: Self,
        status: ServerStatus,
        denied: Option<bool>,
    ) -> ServerStatus {
        if self == latest && self.check_permission(status) {
            denied.map_or(status, ServerStatus::permission)
        } else {
            status
        }
    }
}

impl MachinesPane {
    pub(crate) fn network_target(&self) -> Target {
        Target {
            network: self.network,
            local: self.api.local_connection(),
        }
    }

    pub(crate) fn begin_network_update(&mut self, allowed: bool, cx: &mut Context<Self>) -> bool {
        let local = self.api.local_connection().is_some();
        if self.sandboxes || !matches!(self.page, Page::Main) || !self.network.available(local) {
            return false;
        }
        if self.network.choice != Some(allowed) {
            self.network.choice = Some(allowed);
            cx.emit(MachineEvent::DirectPathsChanged(allowed));
        }
        self.network_status = ServerStatus::Normal;
        cx.notify();
        local
    }
}

#[cfg(test)]
mod tests {
    use super::{ServerStatus, Target};
    use crate::api::Api;
    use desktop_core::Client;
    use desktop_ui::LocalNetwork;

    #[test]
    fn local_network_actions_are_scoped_to_choice_and_connection() {
        let target = |choice| Target {
            network: LocalNetwork {
                choice,
                relay: true,
            },
            local: Api::new(Client::new("http://127.0.0.1:12345", None).unwrap())
                .local_connection(),
        };
        let initial = target(None);
        let other = target(None);
        assert_ne!(initial, other);
        let mut changed = initial;
        changed.network.choice = Some(true);
        assert_ne!(initial, changed);
        assert_ne!(
            changed,
            Target {
                local: None,
                ..changed
            }
        );
    }

    #[test]
    fn permission_checks_require_opt_in_and_cannot_mask_a_failed_update() {
        use ServerStatus::*;
        let local =
            Api::new(Client::new("http://127.0.0.1:12345", None).unwrap()).local_connection();
        let target = |choice| Target {
            network: LocalNetwork {
                choice,
                relay: true,
            },
            local,
        };
        let on = target(Some(true));
        assert!(!target(None).check_permission(Normal));
        assert!(!target(Some(false)).check_permission(Normal));
        assert!(!Target { local: None, ..on }.check_permission(Normal));
        assert!(!on.check_permission(Unconfirmed));
        assert_eq!(on.observe(on, Normal, Some(true)), Denied);
        assert_eq!(on.observe(on, Denied, None), Denied);
        assert_eq!(on.observe(on, Denied, Some(false)), Normal);
        assert_eq!(on.observe(on, Unconfirmed, Some(false)), Unconfirmed);
        assert_eq!(on.observe(target(Some(false)), Normal, Some(true)), Normal);
        let replaced = Target {
            local: Api::new(Client::new("http://127.0.0.1:12345", None).unwrap())
                .local_connection(),
            ..on
        };
        assert_eq!(on.observe(replaced, Normal, Some(true)), Normal);
    }
}
