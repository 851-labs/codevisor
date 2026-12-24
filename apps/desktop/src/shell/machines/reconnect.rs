use super::{OpenTarget, Opening, Shell};
use desktop_core::{
    Client, ConnectionId, ServerError, navigation::Machine, sync::is_identity_mismatch,
};
use desktop_machines::CloudSession;
use gpui::{App, Context, Task, Window};
use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

const INITIAL_VERIFY_DELAY: Duration = Duration::from_secs(1);
const MAX_VERIFY_DELAY: Duration = Duration::from_secs(15);

#[derive(Default)]
pub(super) struct Reconnect {
    pub dialing: HashSet<String>,
    pub verifying: HashMap<String, Verification>,
    retries: HashMap<String, Retry>,
    rejected: HashSet<String>,
}

pub(super) struct Verification {
    pub source: Option<ConnectionId>,
    connection: ConnectionId,
    _task: Task<()>,
}

type VerificationResult = anyhow::Result<(Client, Machine)>;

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
        self.rejected.remove(device);
        self.cancel_pending(device)
    }

    fn cancel_pending(&mut self, device: &str) -> bool {
        self.retries.remove(device);
        self.verifying.remove(device);
        self.dialing.remove(device)
    }

    pub fn reject_identity(&mut self, device: &str) {
        self.cancel_pending(device);
        self.rejected.insert(device.to_owned());
    }

    fn finish_check(&mut self, device: &str, connection: ConnectionId) -> bool {
        if self
            .verifying
            .get(device)
            .is_none_or(|check| check.connection != connection)
        {
            return false;
        }
        self.verifying.remove(device);
        true
    }

    pub(super) fn available(&self, device: &str) -> bool {
        !self.rejected.contains(device)
            && !self.dialing.contains(device)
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
        let Some(session) = self.cloud.as_ref().map(|cloud| cloud.machines.clone()) else {
            return;
        };
        let source = opening.target.source();
        let device = opening.device.clone();
        let connection = client.connection_id();
        let task = cx.spawn_in(w, async move |weak, cx| {
            let result = verify_connected(
                &opening,
                &client,
                || {
                    weak.read_with(cx, |shell, cx| {
                        shell.can_verify(&opening, &client, &session, cx)
                    })
                    .unwrap_or(false)
                },
                identify_relay,
                async |delay| cx.background_executor().timer(delay).await,
            )
            .await;
            let _ = cx.update(|w, cx| {
                let _ = weak.update(cx, |shell, cx| {
                    if !shell
                        .machines
                        .reconnect
                        .finish_check(&opening.device, connection)
                    {
                        return;
                    }
                    if let Some(result) = result {
                        shell.finish_verification(opening, connection, result, w, cx);
                    }
                    cx.notify();
                });
            });
        });
        self.machines.reconnect.verifying.insert(
            device,
            Verification {
                source,
                connection,
                _task: task,
            },
        );
    }

    fn can_verify(
        &self,
        opening: &Opening,
        client: &Client,
        session: &CloudSession,
        cx: &App,
    ) -> bool {
        if self.resetting
            || !self
                .cloud
                .as_ref()
                .is_some_and(|cloud| cloud.machines.same_session(session))
            || !self.owns_relay(&opening.device, client, cx)
            || self
                .machines
                .opening
                .as_ref()
                .is_some_and(|request| request.device == opening.device)
        {
            return false;
        }
        match opening.target {
            OpenTarget::Restore => {
                self.machines.access.as_ref().is_some_and(|access| {
                    access.local_device_id.as_ref() != Some(&opening.device)
                        && !access.changed_keys.contains(&opening.device)
                }) && !self
                    .desks
                    .iter()
                    .any(|s| s.device.as_ref() == Some(&opening.device))
            }
            OpenTarget::Draft(source) => self.desks.iter().any(|s| {
                let desk = s.desk.read(cx);
                desk.connected_client().connection_id() == source && desk.can_connect_draft()
            }),
            OpenTarget::Show(_) => false,
        }
    }

    fn finish_verification(
        &mut self,
        opening: Opening,
        connection: ConnectionId,
        result: VerificationResult,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let interrupted = self.machines.recovery.selected_device(&opening.device);
        let failure = match result {
            Ok((client, machine))
                if !self
                    .desks
                    .iter()
                    .any(|s| s.device.as_ref() == Some(&opening.device)) =>
            {
                self.connected(client, machine, Some(opening), w, cx);
                return;
            }
            Ok(_) => {
                "This device has another connection. Refresh Machines to review it.".to_owned()
            }
            Err(error) => {
                if is_identity_mismatch(&error) {
                    self.reject_relay_identity(&opening.device, connection, cx);
                }
                error.to_string()
            }
        };
        if interrupted {
            self.machines.cancel_return();
            self.warning =
                Some("Couldn’t verify the machine. Review Machines to reconnect.".into());
        }
        if let Some(source) = opening.target.source() {
            self.draft_connection_error(source, &opening.device, &failure, cx);
        }
    }
}

async fn identify_relay(client: Client, device: String) -> VerificationResult {
    desktop_core::background(async move {
        super::super::connections::identify(client, Some(&device)).await
    })
    .await
}

async fn verify_connected(
    opening: &Opening,
    client: &Client,
    current: impl Fn() -> bool,
    mut identify: impl AsyncFnMut(Client, String) -> VerificationResult,
    mut wait: impl AsyncFnMut(Duration),
) -> Option<VerificationResult> {
    let mut delay = INITIAL_VERIFY_DELAY;
    while current() {
        let result = identify(client.clone(), opening.device.clone()).await;
        if !current() {
            return None;
        }
        if !matches!(opening.target, OpenTarget::Restore)
            || !result.as_ref().is_err_and(transient_info_failure)
        {
            return Some(result);
        }
        wait(delay).await;
        delay = (delay * 2).min(MAX_VERIFY_DELAY);
    }
    None
}

fn transient_info_failure(error: &anyhow::Error) -> bool {
    if is_identity_mismatch(error) {
        return false;
    }
    if let Some(server) = error.downcast_ref::<ServerError>() {
        return matches!(server.status.as_u16(), 408 | 429 | 500..=599);
    }
    if error.is::<std::io::Error>() || error.is::<tokio::time::error::Elapsed>() {
        return true;
    }
    error.source().is_some()
        && !error.is::<serde_json::Error>()
        && !error.is::<&'static str>()
        && !error.is::<String>()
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
mod verification_tests;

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
