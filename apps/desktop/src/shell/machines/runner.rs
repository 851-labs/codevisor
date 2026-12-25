mod access;
mod composer;
mod view;
mod wake;

use super::{Machines, Shell, offline::Composer};
use crate::desk::{RunnerChat, RunnerChatState};
use desktop_account::SandboxInterruption;
use desktop_core::{Client, ConnectionId};
use desktop_machines::{CloudSession, PausedRunner, RunnerLocation, RunnerRecovery, RunnerTarget};
use desktop_ui::run_in;
use gpui::{App, Context, Task, Window};
use std::time::{Duration, Instant};
use uuid::Uuid;

const UNAVAILABLE: &str =
    "This sandbox chat is no longer available. Check its status in Sandboxes.";
const VERIFY: &str = "Couldn’t verify the sandbox. Review Machines before reconnecting.";
const POLL: Duration = Duration::from_secs(2);
const WAIT: Duration = Duration::from_secs(180);

pub(super) struct Recovery {
    id: Uuid,
    cloud: CloudSession,
    route: RunnerRecovery,
    chat: RunnerChat,
    composer: Composer,
    progress: Progress,
    status: Status,
    task: Option<Task<()>>,
}

enum Status {
    Working,
    Paused(Box<PausedRunner>),
    Saving(Box<PausedRunner>),
    Waking,
    Review(RunnerTarget),
    Retry,
}

#[derive(Default)]
struct Progress {
    started: Option<Instant>,
    polls: u8,
    errors: u8,
    target: Option<RunnerTarget>,
    waking: Option<RunnerTarget>,
    dialing: bool,
    opened: Option<ConnectionId>,
}

impl Machines {
    pub(in crate::shell) fn cancel_sandbox_return(&mut self) {
        self.runner = None;
        self.guest = None;
    }
}

impl Shell {
    pub(in crate::shell) fn sandbox_interrupted(
        &mut self,
        lost: &SandboxInterruption,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let device = &lost.device;
        let active = self
            .desks
            .iter()
            .position(|entry| entry.device.as_ref() == Some(device));
        if let Some(index) = active
            && self.desks[index]
                .desk
                .read(cx)
                .connected_client()
                .connection_id()
                != lost.connection
        {
            return;
        }
        if let Some(index) = active
            && !self.desks[index]
                .desk
                .read(cx)
                .connected_client()
                .is_runner()
        {
            return self.guest_interrupted(index, lost, window, cx);
        }
        let recovery = active
            .filter(|i| self.current == Some(*i) && self.can_return_to_machine())
            .and_then(|i| {
                let desk = self.desks[i].desk.read(cx);
                let client = desk.connected_client();
                if lost.server != *device
                    || lost.owner_device != "codevisor-cloud"
                    || client.runner_device() != Some(device.as_str())
                    || client.runner_sandbox_id() != Some(lost.sandbox.as_str())
                {
                    return None;
                }
                let cloud = self.cloud.as_ref()?.machines.clone();
                let (chat, address) = desk.interrupted_runner_chat()?;
                let route = RunnerRecovery {
                    sandbox: lost.sandbox.clone(),
                    device: device.clone(),
                    provider: lost.provider.clone(),
                    public_key: lost.public_key.clone(),
                    project: chat.project.clone(),
                    workspace: chat.workspace.clone(),
                };
                Some(Recovery {
                    id: Uuid::new_v4(),
                    route,
                    cloud,
                    chat,
                    composer: Composer::for_wake(address),
                    progress: Progress::default(),
                    status: Status::Working,
                    task: None,
                })
            });
        self.remote_disconnected(device, window, cx);
        if let Some(recovery) = recovery
            && self.current.is_none()
            && self.can_return_to_machine()
        {
            self.machines.cancel_return();
            self.machines.runner = Some(recovery);
            self.recovery_focus.focus(window, cx);
            self.poll_runner(false, window, cx);
        }
    }

    fn returning_to_runner(&self, id: Uuid) -> bool {
        self.current.is_none()
            && self.can_return_to_machine()
            && self.machines.runner.as_ref().is_some_and(|pending| {
                pending.id == id
                    && self
                        .cloud
                        .as_ref()
                        .is_some_and(|access| access.machines.same_login(&pending.cloud))
            })
    }

    fn poll_runner(&mut self, delay: bool, w: &mut Window, cx: &mut Context<Self>) {
        let Some(pending) = self.machines.runner.as_mut() else {
            return;
        };
        let start = pending.progress.started.get_or_insert_with(Instant::now);
        let remaining = WAIT.saturating_sub(start.elapsed());
        if pending.progress.polls >= 90 || remaining.is_zero() {
            pending.status = Status::Retry;
            return;
        }
        pending.progress.polls += 1;
        let id = pending.id;
        let route = pending.route.clone();
        let cloud = pending.cloud.clone();
        pending.task = Some(run_in(
            w,
            cx,
            async move {
                tokio::time::timeout(remaining, async move {
                    if delay {
                        tokio::time::sleep(POLL).await;
                    }
                    route.locate(&cloud).await
                })
                .await?
            },
            move |shell, result, w, cx| {
                if shell.returning_to_runner(id) {
                    shell.located_runner(result, w, cx);
                }
            },
        ));
    }

    fn located_runner(
        &mut self,
        result: anyhow::Result<RunnerLocation>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(pending) = self.machines.runner.as_mut() else {
            return;
        };
        let progress = &mut pending.progress;
        let location = match result {
            Ok(value) => {
                progress.errors = 0;
                value
            }
            Err(_) if progress.errors < 3 => {
                progress.errors += 1;
                RunnerLocation::Waiting
            }
            Err(_) => {
                pending.status = Status::Retry;
                return;
            }
        };
        let candidate = match location {
            RunnerLocation::Waiting => return self.poll_runner(true, w, cx),
            RunnerLocation::Removed => return self.exit_runner(UNAVAILABLE, w, cx),
            RunnerLocation::Paused(paused) => return self.paused_runner(paused, w, cx),
            RunnerLocation::Ready(next) => next,
        };
        if !progress.accepts(&candidate) {
            return self.exit_runner(VERIFY, w, cx);
        }
        match pending
            .route
            .may_resume(&candidate, progress.target.as_ref())
        {
            Err(_) => return self.exit_runner(VERIFY, w, cx),
            Ok(false) => {
                pending.status = Status::Review(candidate);
                return;
            }
            Ok(true) => progress.target = Some(candidate.clone()),
        }
        self.resume_runner(&candidate, w, cx);
    }

    fn resume_runner(&mut self, target: &RunnerTarget, w: &mut Window, cx: &mut Context<Self>) {
        let Some(pending) = &self.machines.runner else {
            return;
        };
        let device = &target.device;
        let opened = pending.progress.opened;
        let index = match self.runner_access(target, cx) {
            access::Access::Denied => return self.exit_runner(VERIFY, w, cx),
            access::Access::Syncing => return self.wait_for_runner_roster(w, cx),
            access::Access::Connect => {
                if opened.is_some() || pending.progress.dialing && !self.machines.connecting(device)
                {
                    return self.retry_runner();
                }
                let sandbox = pending.route.sandbox.clone();
                self.connect_sandbox_guest(device, &sandbox, false, cx);
                if self.machines.connecting(device) {
                    if let Some(pending) = &mut self.machines.runner {
                        pending.progress.dialing = true;
                    }
                    return self.poll_runner(true, w, cx);
                }
                return self.wait_for_runner_roster(w, cx);
            }
            access::Access::Connected(index) => index,
        };
        let entry = &self.desks[index];
        let client = entry.desk.read(cx).connected_client();
        if opened.is_some_and(|id| id != client.connection_id()) {
            return self.exit_runner(VERIFY, w, cx);
        }
        let status = entry
            .desk
            .update(cx, |desk, cx| desk.stage_runner_chat(&pending.chat, w, cx));
        match status {
            RunnerChatState::Selected => self.finish_runner_return(index, w, cx),
            RunnerChatState::Pending => self.poll_runner(true, w, cx),
            RunnerChatState::Rejected => self.exit_runner(UNAVAILABLE, w, cx),
            RunnerChatState::Missing if opened.is_some() => self.poll_runner(true, w, cx),
            RunnerChatState::Missing if device == &pending.route.device => {
                self.exit_runner(UNAVAILABLE, w, cx)
            }
            RunnerChatState::Missing => self.reopen_runner(client, w, cx),
        }
    }

    fn reopen_runner(&mut self, client: Client, w: &mut Window, cx: &mut Context<Self>) {
        let Some(pending) = &mut self.machines.runner else {
            return;
        };
        let id = pending.id;
        let connection = client.connection_id();
        let chat = pending.chat.clone();
        let cloud = pending.cloud.clone();
        let sandbox = pending.route.sandbox.clone();
        pending.task = Some(run_in(
            w,
            cx,
            async move {
                let workspace = cloud
                    .runner_workspace(&client, &sandbox, &chat.project)
                    .await?;
                anyhow::ensure!(workspace.as_ref() == Some(&chat.workspace), UNAVAILABLE);
                chat.reopen(&client).await
            },
            move |shell, result, w, cx| {
                if !shell.returning_to_runner(id) {
                    return;
                }
                if result.is_err() {
                    return shell.retry_runner();
                }
                if let Some(pending) = &mut shell.machines.runner {
                    pending.progress.opened = Some(connection);
                }
                if let Some(server) = shell.desks.iter().find(|entry| {
                    entry.desk.read(cx).connected_client().connection_id() == connection
                }) {
                    server.desk.read(cx).refresh();
                    shell.poll_runner(true, w, cx);
                } else {
                    shell.retry_runner();
                }
            },
        ));
    }

    fn retry_runner(&mut self) {
        if let Some(pending) = &mut self.machines.runner {
            pending.status = Status::Retry;
        }
    }

    fn exit_runner(&mut self, reason: &str, w: &mut Window, cx: &mut Context<Self>) {
        self.show_connections(w, cx);
        self.warning = Some(reason.to_owned());
    }
}
