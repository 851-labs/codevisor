use super::*;
use desktop_account::MachineAccess;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Access {
    Denied,
    Syncing,
    Connect,
    Connected(usize),
}

fn registration(
    access: Option<&MachineAccess>,
    provider: &str,
    device: &str,
    expected: &str,
    key: Option<&str>,
) -> Access {
    let Some(access) = access else {
        return Access::Syncing;
    };
    if access.local_device_id.as_deref() == Some(device)
        || access.changed_keys.contains(device)
        || key.is_some_and(|key| key != expected)
        || access.sandboxes.get(device).is_some_and(|origin| {
            origin.provider != provider || origin.owner_device_id != "codevisor-cloud"
        })
    {
        return Access::Denied;
    }
    if key.is_none() || !access.verified_keys.contains_key(device) {
        return Access::Syncing;
    }
    if access.sandboxes.contains_key(device) {
        Access::Connect
    } else {
        Access::Denied
    }
}

impl Shell {
    pub(super) fn runner_access(&self, target: &RunnerTarget, cx: &App) -> Access {
        let (Some(pending), Some(account)) = (&self.machines.runner, &self.account) else {
            return Access::Denied;
        };
        let device = &target.device;
        let account = account.read(cx);
        let access = registration(
            account.machine_access().as_ref(),
            &pending.route.provider,
            device,
            &target.public_key,
            account.registered_key(device),
        );
        if access != Access::Connect {
            return access;
        }
        let mut devices = self
            .desks
            .iter()
            .enumerate()
            .filter(|(_, server)| server.device.as_ref() == Some(device));
        let Some((index, server)) = devices.next() else {
            return if self.machines.connecting(device) || self.machines.reconnect.available(device)
            {
                Access::Connect
            } else {
                Access::Denied
            };
        };
        let client = server.desk.read(cx).connected_client();
        if devices.next().is_some()
            || !self.owns_relay(device, &client, cx)
            || client.runner_device() != Some(device.as_str())
            || client.runner_sandbox_id() != Some(pending.route.sandbox.as_str())
        {
            return Access::Denied;
        }
        Access::Connected(index)
    }

    pub(super) fn wait_for_runner_roster(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(account) = &self.account
            && self
                .machines
                .runner
                .as_ref()
                .is_some_and(|pending| pending.progress.polls % 3 == 1)
        {
            account.update(cx, |account, cx| account.refresh_roster(cx));
        }
        self.poll_runner(true, w, cx);
    }
}

#[cfg(test)]
mod tests;
