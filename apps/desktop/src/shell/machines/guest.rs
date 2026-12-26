mod access;
mod resume;
mod view;

use super::{Arrival, OpenTarget, Shell, offline::Composer, sandboxes::Endpoint};
use crate::{
    desk::{InterruptedChat, ReconnectMessage},
    profile::sidebar::Owner,
};
use desktop_account::SandboxInterruption;
use desktop_core::Client;
use desktop_machines::{CloudSession, SandboxPower, WorkspaceGuest, WorkspaceSandbox};
use gpui::{App, Context, Task, Window};
use std::time::Duration;
use uuid::Uuid;

pub(super) struct Recovery {
    id: Uuid,
    cloud: CloudSession,
    owner: Owner,
    sandbox: String,
    guest: WorkspaceGuest,
    chat: InterruptedChat,
    composer: Composer,
    state: State,
    task: Option<Task<()>>,
}

enum State {
    Looking,
    Offer(WorkspaceSandbox),
    Preparing(WorkspaceSandbox),
    Connecting(WorkspaceSandbox),
    Retry,
}

impl Recovery {
    pub(super) fn active_composer(&mut self, id: Uuid) -> Option<&mut Composer> {
        (id == self.id && matches!(self.state, State::Offer(_))).then_some(&mut self.composer)
    }

    fn matches(&self, target: &WorkspaceSandbox) -> bool {
        target.guest() == &self.guest
            && target.hosts_chat(&self.sandbox, self.chat.workspace(), self.chat.project())
            && target.same_session(&self.cloud)
    }
}

impl Shell {
    fn interrupted_guest(
        &self,
        index: usize,
        lost: &SandboxInterruption,
        cx: &App,
    ) -> Option<Box<Recovery>> {
        if self.current != Some(index) || !self.can_return_to_machine() {
            return None;
        }
        let desk = self.desks.get(index)?.desk.read(cx);
        let owner = desk.owner();
        if owner.device() != Some(lost.device.as_str())
            || owner.server != lost.server
            || owner.runner_sandbox().is_some()
            || desk.connected_client().connection_id() != lost.connection
        {
            return None;
        }
        let chat = desk.interrupted_chat(cx)?;
        let guest = WorkspaceGuest {
            server: owner.server.clone(),
            installation: owner.instance()?.into(),
            device: lost.device.clone(),
            provider: lost.provider.clone(),
            owner_device: lost.owner_device.clone(),
            public_key: lost.public_key.clone(),
            checkout: Some(chat.project().into()),
            workspaces: vec![chat.workspace().into()],
        };
        Some(Box::new(Recovery {
            id: Uuid::new_v4(),
            cloud: self.cloud.as_ref()?.machines.clone(),
            owner: owner.clone(),
            sandbox: lost.sandbox.clone(),
            guest,
            composer: Composer::for_wake(chat.address.clone()),
            chat,
            state: State::Looking,
            task: None,
        }))
    }

    pub(super) fn guest_interrupted(
        &mut self,
        index: usize,
        lost: &SandboxInterruption,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let pending = self.interrupted_guest(index, lost, cx);
        self.remote_disconnected(&lost.device, w, cx);
        if let Some(guest) = pending
            && self.current.is_none()
            && self.can_return_to_machine()
        {
            self.machines.cancel_return();
            self.machines.guest = Some(guest);
            self.recovery_focus.focus(w, cx);
            self.find_guest(w, cx);
        }
    }

    fn find_guest(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let routes = self.guest_owners(cx);
        let Some(active) = &mut self.machines.guest else {
            return;
        };
        let id = Uuid::new_v4();
        active.id = id;
        active.state = State::Looking;
        let request =
            WorkspaceSandbox::load(active.cloud.clone(), routes, vec![active.guest.clone()]);
        active.task = Some(desktop_ui::run_in(
            w,
            cx,
            request,
            move |shell, result, w, cx| {
                if !shell.returning_to_guest(id) {
                    return;
                }
                let target = result
                    .ok()
                    .and_then(|mut rows| (rows.len() == 1).then(|| rows.remove(0)));
                shell.offer_guest(target, w, cx);
            },
        ));
        cx.notify();
    }

    fn offer_guest(
        &mut self,
        target: Option<WorkspaceSandbox>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(target) = target.filter(|target| self.verified_guest(target, None, cx)) else {
            return self.guest_retry();
        };
        let Some(active) = &mut self.machines.guest else {
            return;
        };
        if !active.matches(&target) {
            return self.guest_retry();
        }
        active.state = State::Offer(target);
        active
            .composer
            .mount(active.id, &self.profile.read(cx).drafts.clone(), w, cx);
    }

    fn returning_to_guest(&self, id: Uuid) -> bool {
        self.current.is_none()
            && self.can_return_to_machine()
            && self.machines.guest.as_ref().is_some_and(|active| {
                active.id == id
                    && self
                        .cloud
                        .as_ref()
                        .is_some_and(|cloud| cloud.machines.same_login(&active.cloud))
            })
    }

    fn guest_retry(&mut self) {
        if let Some(active) = &mut self.machines.guest {
            active.state = State::Retry;
        }
    }
}
