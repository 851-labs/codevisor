use super::*;
use crate::shell::machines::sandboxes::proof::{Decision, GuestProof};

impl Shell {
    pub(in crate::shell::machines) fn reconcile_guest(&mut self, cx: &mut Context<Self>) {
        let Some(active) = &self.machines.guest else {
            return;
        };
        let Some(account) = self.account.as_ref().map(|account| account.read(cx)) else {
            return;
        };
        let guest = &active.guest;
        let key = account.registered_key(&guest.device);
        let proof = GuestProof::for_workspace(guest, None);
        if key.is_none() || proof.check(account.machine_access().as_ref(), key) == Decision::Denied
        {
            self.machines.guest = None;
            self.warning = Some(
                "The sandbox registration changed. Review Machines before reconnecting.".into(),
            );
            cx.notify();
        }
    }

    pub(super) fn guest_owners(&self, cx: &App) -> Vec<Endpoint> {
        let Some(account) = self.account.as_ref().map(|account| account.read(cx)) else {
            return Vec::new();
        };
        let Some(access) = account.machine_access() else {
            return Vec::new();
        };
        let local = self.dev_client(cx);
        self.desks
            .iter()
            .filter_map(|server| {
                let desk = server.desk.read(cx);
                let client = desk.connected_client();
                let connection = client.connection_id();
                if !desk.accepts_bot_list(connection) || !desk.participates_in_fleet() {
                    return None;
                }
                let device = match &server.device {
                    Some(device)
                        if !access.changed_keys.contains(device)
                            && !access.sandboxes.contains_key(device)
                            && account.owns_connection(device, connection) =>
                    {
                        device
                    }
                    None if local
                        .as_ref()
                        .is_some_and(|c| c.connection_id() == connection) =>
                    {
                        access.local_device_id.as_ref()?
                    }
                    _ => return None,
                };
                Some((desk.machine().clone(), client, device.clone()))
            })
            .collect()
    }

    pub(in crate::shell::machines) fn verified_guest(
        &self,
        target: &WorkspaceSandbox,
        verified: Option<&str>,
        cx: &App,
    ) -> bool {
        let guest = target.guest();
        if !self
            .cloud
            .as_ref()
            .is_some_and(|c| target.same_session(&c.machines))
        {
            return false;
        }
        let Some(account) = self.account.as_ref().map(|account| account.read(cx)) else {
            return false;
        };
        let registration = GuestProof::for_workspace(guest, verified);
        if registration.check(
            account.machine_access().as_ref(),
            account.registered_key(&guest.device),
        ) != Decision::Verified
        {
            return false;
        }

        let Some(owner) = target.owner_connection() else {
            return guest.owner_device == "codevisor-cloud";
        };
        self.guest_owners(cx).iter().any(|(_, client, device)| {
            owner == client.connection_id() && *device == guest.owner_device
        })
    }

    fn matching_guest_connection(
        &self,
        active: &Recovery,
        owner: &Owner,
        client: &Client,
        cx: &App,
    ) -> bool {
        let State::Connecting(target) = &active.state else {
            return false;
        };
        self.returning_to_guest(active.id)
            && &active.owner == owner
            && client.is_relayed()
            && !client.is_runner()
            && active.matches(target)
            && self.verified_guest(target, None, cx)
            && self.account.as_ref().is_some_and(|account| {
                account
                    .read(cx)
                    .connection_sandbox(&active.guest.device, client.connection_id())
                    == Some(active.sandbox.as_str())
            })
    }

    pub(in crate::shell) fn accept_guest(
        &mut self,
        owner: &Owner,
        client: &Client,
        opening: &OpenTarget,
        cx: &App,
    ) -> Option<(Arrival, Option<ReconnectMessage>)> {
        let active = self.machines.guest.as_ref()?;
        if owner.device() != Some(&active.guest.device)
            || !matches!(opening, OpenTarget::Restore)
            || !matches!(active.state, State::Connecting(_))
        {
            return None;
        }
        if !self.matching_guest_connection(active, owner, client, cx) {
            self.machines.guest = None;
            return Some((Arrival::Reject, None));
        }
        let active = self.machines.guest.take()?;
        let pending = active.composer.queued().then_some(ReconnectMessage {
            chat: active.chat,
            messages: active.composer.queued,
        });
        Some((Arrival::Resume, pending))
    }
}
