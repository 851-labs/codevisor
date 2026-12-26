use super::{LaunchEvent, Launcher, Pending, Purpose};
use crate::controls::pill;
use gpui::{Context, Div, Stateful, prelude::*};

#[derive(PartialEq, Eq)]
enum Action {
    Account,
    Machines,
    Sandboxes,
    Connect(Pending),
}

impl Action {
    fn label(&self) -> &'static str {
        match self {
            Self::Account => "Sign In",
            Self::Machines => "Manage Machines",
            Self::Sandboxes => "Manage Sandboxes",
            Self::Connect(_) => "Connect Host",
        }
    }
}

impl Launcher {
    fn sandbox_action(&self) -> Option<Action> {
        let plan = self.draft.sandbox.as_ref()?;
        if self.fleet.checking_profile(&plan.choice.profile)
            || self.fleet.waiting_for_connection()
            || self.readonly()
            || self.sandbox_unavailable().is_none()
        {
            return None;
        }
        if !cfg!(feature = "relay") {
            return Some(Action::Sandboxes);
        }
        if self.fleet.account.is_none() {
            return Some(Action::Account);
        }
        if !self.routed() || !self.fleet.can_connect() {
            return Some(Action::Machines);
        }
        let current = self
            .fleet
            .catalog
            .profile(&plan.choice.profile)
            .filter(|profile| plan.matches(profile, self.fleet.account.as_deref()));
        if let Some(id) = current.and_then(|profile| profile.host_machine_id.as_deref()) {
            let Some(host) = self.fleet.catalog.machine(id) else {
                return Some(Action::Machines);
            };
            if !host.is_available() {
                return Some(
                    Pending::for_machine(host, Purpose::SandboxHost)
                        .map_or(Action::Machines, Action::Connect),
                );
            }
        }
        Some(Action::Sandboxes)
    }

    pub(in crate::launch) fn sandbox_recovery(&self, cx: &Context<Self>) -> Option<Stateful<Div>> {
        let action = self.sandbox_action()?;
        let label = action.label();
        Some(
            pill("sandbox-recovery", label, cx)
                .child(label)
                .on_click(cx.listener(move |this, _, _, cx| {
                    if this.sandbox_action().as_ref() != Some(&action) {
                        return;
                    }
                    match &action {
                        Action::Account => cx.emit(LaunchEvent::Account),
                        Action::Connect(pending) => this.connect_machine(pending.clone(), cx),
                        Action::Machines | Action::Sandboxes => cx.emit(LaunchEvent::Machines {
                            sandboxes: matches!(action, Action::Sandboxes),
                        }),
                    }
                })),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_machines::{ChatAvailability, ChatMachine};

    #[test]
    fn a_host_connection_does_not_replace_the_selected_composer_machine() {
        let mut host = ChatMachine {
            id: "host".into(),
            name: "Host".into(),
            is_current: false,
            online: true,
            device_id: Some("approved".into()),
            icon: None,
            connection_id: None,
            features: vec![],
            capabilities: vec![],
            availability: ChatAvailability::Unavailable("Connect".into()),
        };
        let connect = || Pending::for_machine(&host, Purpose::SandboxHost).unwrap();
        let host_request = connect();
        assert_eq!(host_request.machine, "host");
        assert!(host_request != Pending::for_machine(&host, Purpose::Switch).unwrap());
        host.device_id = Some("another".into());
        assert!(Pending::for_machine(&host, Purpose::SandboxHost).unwrap() != host_request);
        host.online = false;
        assert!(Pending::for_machine(&host, Purpose::SandboxHost).is_none());
        host.online = true;
        host.availability = ChatAvailability::Checking;
        assert!(Pending::for_machine(&host, Purpose::SandboxHost).is_none());
        assert!(Pending::for_machine(&host, Purpose::Switch).is_none());
        host.availability = ChatAvailability::Unavailable("Connect".into());
        host.connection_id = Some(
            desktop_core::Client::new("https://host.example.test", None)
                .unwrap()
                .connection_id(),
        );
        assert!(Pending::for_machine(&host, Purpose::SandboxHost).is_none());
    }
}
