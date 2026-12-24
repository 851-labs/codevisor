use super::Shell;
use crate::desk::Desk;
use desktop_bots::ConnectBot;
use desktop_machines::{BotSandbox, BotSandboxPower};
use gpui::{App, Context, Entity};
use std::time::Duration;

const UNAVAILABLE: &str =
    "Couldn’t reconnect the sandbox. Check its status in Sandboxes and try again.";

impl Shell {
    pub(super) fn guest_current(
        &self,
        request: &ConnectBot,
        target: &BotSandbox,
        cx: &App,
    ) -> bool {
        let guest = target.guest();
        let Some(link) = request.machine.sandbox.as_ref() else {
            return false;
        };
        if link.id != target.id()
            || link.workspace != target.workspace()
            || link.wake != (target.power() == BotSandboxPower::Paused)
            || guest.device != request.machine.device
            || guest.server != request.server
            || guest.installation != request.installation
            || !self
                .cloud
                .as_ref()
                .is_some_and(|c| target.same_session(&c.machines))
        {
            return false;
        }
        let Some(account) = self.account.as_ref().map(|account| account.read(cx)) else {
            return false;
        };
        let Some(access) = account.machine_access() else {
            return false;
        };
        if account.registered_key(&guest.device) != Some(&guest.public_key)
            || access.verified_keys.get(&guest.device) != Some(&request.machine.verified_key)
            || !access.sandboxes.get(&guest.device).is_some_and(|origin| {
                origin.provider == guest.provider && origin.owner_device_id == guest.owner_device
            })
        {
            return false;
        }
        let Some(owner) = target.owner_connection() else {
            return guest.owner_device == "codevisor-cloud";
        };
        self.desks.iter().any(|entry| {
            let desk = entry.desk.read(cx);
            if !desk.accepts_bot_list(owner) || !desk.includes_peer_bots() {
                return false;
            }
            match &entry.device {
                Some(device) => {
                    *device == guest.owner_device
                        && !access.changed_keys.contains(device)
                        && account.owns_connection(device, owner)
                }
                None => {
                    access.local_device_id.as_ref() == Some(&guest.owner_device)
                        && self
                            .dev_client(cx)
                            .is_some_and(|client| client.connection_id() == owner)
                }
            }
        })
    }

    pub(super) fn resume_bot_guest(
        &mut self,
        desk: &Entity<Desk>,
        request: &ConnectBot,
        w: &mut gpui::Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(target) = self
            .machines
            .bot_guests
            .offers
            .iter()
            .find(|target| self.guest_current(request, target, cx))
            .cloned()
        else {
            return false;
        };
        if !self.machines.reconnect.available(&request.machine.device) {
            return false;
        }
        self.machines.cancel_return();
        let guest = target.clone();
        let view = desk.downgrade();
        let task = cx.spawn_in(w, async move |weak, cx| {
            let plan = desktop_core::background(guest.prepare()).await;
            let allowed = weak
                .read_with(cx, |shell, cx| {
                    view.upgrade()
                        .is_some_and(|desk| shell.can_resume(&desk, cx))
                })
                .unwrap_or(false);
            let ready = match plan {
                Ok(plan) if allowed => desktop_core::background(plan.ready()).await.is_ok(),
                _ => false,
            };
            for attempt in 0..=15 {
                let again = cx
                    .update(|w, cx| {
                        weak.update(cx, |shell, cx| {
                            let Some(desk) = view.upgrade() else {
                                return false;
                            };
                            shell.connect_awake(&desk, ready, attempt, w, cx)
                        })
                        .unwrap_or(false)
                    })
                    .unwrap_or(false);
                if !again {
                    return;
                }
                cx.background_executor().timer(Duration::from_secs(2)).await;
            }
        });
        desk.update(cx, |desk, cx| {
            desk.begin_rejoin(request.clone(), Some((target, task)), cx)
        });
        true
    }

    fn can_resume(&self, desk: &Entity<Desk>, cx: &App) -> bool {
        let source = desk.read(cx);
        let (Some(request), Some(target)) = (source.reconnecting_bot(), source.rejoining_guest())
        else {
            return false;
        };
        let device = &request.machine.device;
        !self.resetting
            && !self.showing_account
            && self.current.is_some_and(|i| self.desks[i].desk == *desk)
            && source.accepts_rejoin()
            && source.waiting_for_guest()
            && self.machines.opening.is_none()
            && !self.machines.reconnect.explicit_pending()
            && self.bot_machine_current(request, cx)
            && self.guest_current(request, target, cx)
            && self.machines.reconnect.available(device)
            && self.desks.iter().all(|d| d.device.as_ref() != Some(device))
    }

    fn connect_awake(
        &mut self,
        desk: &Entity<Desk>,
        ready: bool,
        attempt: usize,
        w: &mut gpui::Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let source = desk.read(cx);
        let Some(target) = source.rejoining_guest() else {
            return false;
        };
        let authorized = ready && self.can_resume(desk, cx);
        if authorized {
            let device = target.guest().device.clone();
            let id = target.id().to_owned();
            self.connect_sandbox_guest(&device, &id, attempt.is_multiple_of(3), cx);
            if self.machines.connecting(&device) {
                desk.update(cx, |desk, cx| desk.guest_dialing(cx));
                return false;
            }
            if attempt < 15 {
                return true;
            }
        }
        desk.update(cx, |desk, cx| desk.rejoin_failed(UNAVAILABLE, cx));
        if !self.resetting {
            self.machines_changed(w, cx);
        }
        false
    }
}
