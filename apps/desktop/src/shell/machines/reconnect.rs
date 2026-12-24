use super::{OpenTarget, Opening, Shell};
use desktop_core::{Client, ConnectionId};
use gpui::{App, Context, Task, Window};
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

#[derive(Default)]
pub(super) struct Reconnect {
    pub dialing: HashSet<String>,
    pub verifying: HashMap<String, Verification>,
    retries: HashMap<String, Retry>,
}

pub(super) struct Verification {
    pub source: Option<ConnectionId>,
    _task: Task<()>,
}

#[derive(Default)]
struct Retry {
    failures: u8,
    waiting: Option<Task<()>>,
}

impl Retry {
    fn delay(&mut self) -> Duration {
        self.failures = self.failures.saturating_add(1);
        Duration::from_secs((1u64 << self.failures.min(6)).min(60))
    }
}

impl Reconnect {
    pub fn explicit_pending(&self) -> bool {
        self.verifying.values().any(|v| v.source.is_some())
    }

    pub fn take(&mut self, device: &str) -> bool {
        self.retries.remove(device);
        self.verifying.remove(device);
        self.dialing.remove(device)
    }

    fn available(&self, device: &str) -> bool {
        !self.dialing.contains(device)
            && !self.verifying.contains_key(device)
            && self
                .retries
                .get(device)
                .is_none_or(|retry| retry.waiting.is_none())
    }
}

impl Shell {
    pub(in crate::shell) fn owns_relay(&self, device: &str, client: &Client, cx: &App) -> bool {
        client.is_relayed()
            && self.cloud.is_some()
            && self.account.as_ref().is_some_and(|account| {
                account
                    .read(cx)
                    .owns_connection(device, client.connection_id())
            })
    }

    pub(in crate::shell) fn connect_bot_guest(
        &mut self,
        device: &str,
        sandbox: &str,
        refresh: bool,
        cx: &mut Context<Self>,
    ) {
        let Some(account) = self
            .account
            .clone()
            .filter(|_| self.cloud.is_some() && !self.resetting)
        else {
            return;
        };
        if self
            .machines
            .opening
            .as_ref()
            .is_some_and(|request| request.device == device)
            || !self.machines.reconnect.available(device)
            || self
                .desks
                .iter()
                .any(|server| server.device.as_deref() == Some(device))
        {
            return;
        }
        if account.update(cx, |account, cx| {
            account.connect_machine(device, Some(sandbox), cx)
        }) {
            self.machines.reconnect.dialing.insert(device.into());
        } else if refresh {
            account.update(cx, |account, cx| account.network_changed(cx));
        }
    }

    pub(in crate::shell) fn reconnect_available(&mut self, cx: &mut Context<Self>) {
        let Some(account) = self
            .account
            .clone()
            .filter(|_| self.cloud.is_some() && self.machines.access.is_some() && !self.resetting)
        else {
            return;
        };
        let candidates = account.read(cx).reconnect_candidates();
        for device in candidates {
            if !self.machines.reconnect.available(&device)
                || self
                    .machines
                    .opening
                    .as_ref()
                    .is_some_and(|o| o.device == device)
                || self
                    .desks
                    .iter()
                    .any(|server| server.device.as_ref() == Some(&device))
            {
                continue;
            }
            if account.update(cx, |account, cx| account.reconnect_machine(&device, cx)) {
                self.machines.reconnect.dialing.insert(device);
            }
        }
    }

    pub(super) fn retry_reconnect(&mut self, device: &str, cx: &mut Context<Self>) {
        let retry = self
            .machines
            .reconnect
            .retries
            .entry(device.into())
            .or_default();
        if retry.waiting.is_some() {
            return;
        }
        let pause = retry.delay();
        let device = device.to_owned();
        retry.waiting = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(pause).await;
            let _ = weak.update(cx, |shell, cx| {
                if let Some(retry) = shell.machines.reconnect.retries.get_mut(&device) {
                    retry.waiting = None;
                    shell.reconnect_available(cx);
                }
            });
        }));
    }

    pub(super) fn verify_background(
        &mut self,
        opening: Opening,
        client: Client,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let source = opening.target.source();
        let device = opening.device.clone();
        let device_for_check = device.clone();
        let task = desktop_ui::run_in(
            w,
            cx,
            async move { super::super::connections::identify(client, Some(&device)).await },
            move |shell, result, w, cx| {
                shell.machines.reconnect.verifying.remove(&opening.device);
                if shell.cloud.is_none() || shell.resetting {
                    return;
                }
                if let Some(source) = source
                    && !shell.desks.iter().any(|s| {
                        let desk = s.desk.read(cx);
                        desk.connected_client().connection_id() == source
                            && desk.can_connect_draft()
                    })
                {
                    return;
                }
                let failure = match result {
                    Ok((client, _)) if !shell.owns_relay(&opening.device, &client, cx) => return,
                    Ok((client, machine))
                        if !shell.desks.iter().any(|s| {
                            s.desk
                                .read(cx)
                                .machine_id()
                                .eq_ignore_ascii_case(&machine.id)
                                || s.device.as_ref() == Some(&opening.device)
                        }) =>
                    {
                        shell.connected(client, machine, Some(opening), w, cx);
                        return;
                    }
                    Ok(_) => "This device has another connection. Refresh Machines to review it."
                        .to_owned(),
                    Err(error) => error.to_string(),
                };
                if let Some(source) = source {
                    shell.draft_connection_error(source, &opening.device, &failure, cx);
                }
            },
        );
        self.machines.reconnect.verifying.insert(
            device_for_check,
            Verification {
                source,
                _task: task,
            },
        );
    }
}

impl OpenTarget {
    pub fn source(&self) -> Option<ConnectionId> {
        if let Self::Draft(source) = self {
            Some(*source)
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failed_reconnects_back_off_independently_and_end_when_a_connection_arrives() {
        let mut background = Reconnect::default();
        let retry = background.retries.entry("one".into()).or_default();
        assert_eq!(
            (0..8).map(|_| retry.delay().as_secs()).collect::<Vec<_>>(),
            [2, 4, 8, 16, 32, 60, 60, 60]
        );
        retry.waiting = Some(Task::ready(()));
        assert!(!background.available("one"));
        assert!(background.available("two"));
        background.dialing.insert("two".into());
        assert!(!background.available("two"));
        assert!(!background.take("one"));
        assert!(background.take("two"));
        assert!(background.available("one"));
        assert!(background.available("two"));
    }
}
