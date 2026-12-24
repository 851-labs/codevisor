#[cfg(test)]
mod tests;
mod view;

use super::{Machines, Shell};
use crate::profile::sidebar::Owner;
use gpui::{App, Context};
use std::collections::HashMap;

const UNAVAILABLE: &str = "The machine is no longer available. Review Machines to reconnect.";

#[derive(Default)]
pub(super) struct Recovery {
    expected: HashMap<String, Owner>,
    selected: Option<Interrupted>,
}

struct Interrupted {
    device: String,
    title: String,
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
            });
        }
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
    pub(in crate::shell) fn arrival(&mut self, owner: &Owner, explicit: bool) -> Arrival {
        self.recovery.arrival(owner, explicit)
    }

    pub(in crate::shell) fn interrupted_machine(&self) -> Option<&str> {
        self.recovery
            .selected
            .as_ref()
            .map(|lost| lost.title.as_str())
    }

    pub(in crate::shell) fn cancel_return(&mut self) {
        self.recovery.selected = None;
        self.runner = None;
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

    pub(super) fn relay_interrupted(&mut self, device: &str, cx: &App) -> bool {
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
        }
        true
    }

    pub(in crate::shell) fn reconcile_recovery(&mut self, cx: &mut Context<Self>) {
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
