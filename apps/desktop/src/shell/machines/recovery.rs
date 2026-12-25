#[cfg(test)]
mod tests;
mod view;

use super::{Machines, Shell, offline::Composer};
use crate::desk::{InterruptedChat, ReconnectMessage};
use crate::profile::sidebar::Owner;
use gpui::{Context, Task, Window};
use std::collections::HashMap;
use uuid::Uuid;

const UNAVAILABLE: &str = "The machine is no longer available. Review Machines to reconnect.";

#[derive(Default)]
pub(super) struct Recovery {
    expected: HashMap<String, Owner>,
    selected: Option<Interrupted>,
}

struct Interrupted {
    device: String,
    title: String,
    chat: Option<ReturnChat>,
}

struct ReturnChat {
    id: Uuid,
    chat: InterruptedChat,
    composer: Composer,
    saving: Option<Task<()>>,
}

#[derive(Debug, Eq, PartialEq)]
pub(in crate::shell) enum Arrival {
    Background,
    Resume,
    Reject,
}

impl Recovery {
    fn remember(&mut self, owner: &Owner, title: Option<&str>) {
        let Some(device) = owner.device() else {
            return;
        };
        self.expected.insert(device.into(), owner.clone());
        if let Some(title) = title {
            self.selected = Some(Interrupted {
                device: device.into(),
                title: title.into(),
                chat: None,
            });
        }
    }

    fn active_chat(&mut self, id: Uuid) -> Option<&mut ReturnChat> {
        self.selected
            .as_mut()?
            .chat
            .as_mut()
            .filter(|chat| chat.id == id)
    }

    pub(super) fn active_composer(&mut self, id: Uuid) -> Option<&mut Composer> {
        Some(&mut self.active_chat(id)?.composer)
    }

    pub(super) fn selected_device(&self, device: &str) -> bool {
        self.selected
            .as_ref()
            .is_some_and(|lost| lost.device == device)
    }

    pub(super) fn forget(&mut self, device: &str) -> bool {
        self.expected.remove(device);
        self.selected
            .take_if(|lost| lost.device == device)
            .is_some()
    }

    fn arrival(&mut self, owner: &Owner, explicit: bool) -> Arrival {
        let Some(device) = owner.device() else {
            return Arrival::Background;
        };
        let matches = self.expected.get(device).map(|expected| expected == owner);
        let interrupted = self.forget(device);
        match (matches, explicit, interrupted) {
            (Some(false), false, _) => Arrival::Reject,
            (Some(true), false, true) => Arrival::Resume,
            _ => Arrival::Background,
        }
    }
}

impl Machines {
    pub(in crate::shell) fn arrival(
        &mut self,
        owner: &Owner,
        explicit: bool,
    ) -> (Arrival, Option<ReconnectMessage>) {
        let selected = self
            .recovery
            .selected
            .as_mut()
            .filter(|lost| Some(lost.device.as_str()) == owner.device())
            .and_then(|lost| lost.chat.take());
        let arrival = self.recovery.arrival(owner, explicit);
        let message = selected
            .filter(|active| arrival == Arrival::Resume && active.composer.queued())
            .map(|active| ReconnectMessage {
                chat: active.chat,
                messages: active.composer.queued,
            });
        (arrival, message)
    }

    pub(in crate::shell) fn interrupted_machine(&self) -> Option<&str> {
        self.recovery
            .selected
            .as_ref()
            .map(|lost| lost.title.as_str())
    }

    pub(in crate::shell) fn cancel_return(&mut self) {
        self.recovery.selected = None;
        self.cancel_sandbox_return();
    }
}

impl Shell {
    pub(in crate::shell) fn can_return_to_machine(&self) -> bool {
        !self.resetting
            && !self.showing_account
            && self.connecting.is_none()
            && self.guide.pane.is_none()
            && self.machines.opening.is_none()
    }

    pub(super) fn relay_interrupted(
        &mut self,
        device: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let entry = self
            .desks
            .iter()
            .enumerate()
            .find(|(_, server)| server.device.as_deref() == Some(device));
        if let Some((_, server)) = entry
            && self.owns_relay(device, &server.desk.read(cx).connected_client(), cx)
        {
            return false;
        }
        let approved = self.cloud.is_some()
            && self
                .account
                .as_ref()
                .is_some_and(|a| a.read(cx).can_resume_machine(device));
        if !approved {
            if self.machines.recovery.forget(device) {
                self.warning = Some(UNAVAILABLE.into());
            }
        } else if let Some((index, server)) = entry {
            let selected = self.current == Some(index) && self.can_return_to_machine();
            self.machines.recovery.remember(
                server.desk.read(cx).owner(),
                selected.then_some(server.title.as_str()),
            );
            if selected
                && let Some(chat) = server.desk.read(cx).interrupted_chat(cx)
                && let Some(offer) = self.machines.recovery.selected.as_mut()
            {
                let id = Uuid::new_v4();
                let mut composer = Composer::new(chat.address.clone());
                let drafts = self.profile.read(cx).drafts.clone();
                composer.mount(id, &drafts, w, cx);
                offer.chat = Some(ReturnChat {
                    id,
                    chat,
                    composer,
                    saving: None,
                });
            }
        }
        true
    }

    pub(super) fn queue_return_message(
        &mut self,
        id: Uuid,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.current.is_some()
            || !self.can_return_to_machine()
            || self.machines.runner.is_some()
            || self.cloud.is_none()
        {
            return;
        }
        let Some(lost) = &self.machines.recovery.selected else {
            return;
        };
        if !self
            .account
            .as_ref()
            .is_some_and(|a| a.read(cx).can_resume_machine(&lost.device))
        {
            return;
        }
        let Some(active) = self.machines.recovery.active_chat(id) else {
            return;
        };
        let drafts = self.profile.read(cx).drafts.clone();
        if active.composer.queue(&drafts, cx) {
            active.composer.mount(id, &drafts, w, cx);
            active.composer.focus(w, cx);
            active.saving = Some(desktop_ui::run(
                cx,
                drafts.checkpoint(),
                move |shell, result, _| {
                    if result.is_err()
                        && let Some(composer) = shell.machines.recovery.active_composer(id)
                    {
                        composer.error = Some("Couldn’t save your message on this device. Keep the app open until it reconnects.".into());
                    }
                },
            ));
        }
        cx.notify();
    }

    pub(in crate::shell) fn reconcile_recovery(&mut self, cx: &mut Context<Self>) {
        self.reconcile_guest(cx);
        let Some(account) = self.account.as_ref().map(|a| a.read(cx)) else {
            return;
        };
        let recovery = &mut self.machines.recovery;
        recovery
            .expected
            .retain(|device, _| account.can_resume_machine(device));
        if recovery
            .selected
            .take_if(|lost| !recovery.expected.contains_key(&lost.device))
            .is_some()
        {
            self.warning = Some(UNAVAILABLE.into());
            cx.notify();
        }
    }
}
