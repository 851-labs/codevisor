use super::Shell;
use crate::desk::Desk;
use desktop_bots::ConnectBot;
use desktop_machines::{SandboxPower, WorkspaceSandbox, WorkspaceWake};
use gpui::{App, Context, Entity};
use std::time::Duration;

const UNAVAILABLE: &str =
    "Couldn’t reconnect the sandbox. Check its status in Sandboxes and try again.";

impl Shell {
    pub(super) fn guest_current(
        &self,
        request: &ConnectBot,
        target: &WorkspaceSandbox,
        cx: &App,
    ) -> bool {
        let guest = target.guest();
        let Some(link) = request.machine.sandbox.as_ref() else {
            return false;
        };
        if link.id != target.id()
            || link.workspace != target.workspace()
            || link.wake != (target.power() == SandboxPower::Paused)
            || guest.device != request.machine.device
            || guest.server != request.server
            || guest.installation != request.installation
        {
            return false;
        }
        self.verified_guest(target, Some(&request.machine.verified_key), cx)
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
            let result = match plan {
                Ok(plan) if allowed => desktop_core::background(plan.ready()).await.ok(),
                _ => None,
            };
            for attempt in 0..=15 {
                let again = cx
                    .update(|w, cx| {
                        weak.update(cx, |shell, cx| {
                            let Some(desk) = view.upgrade() else {
                                return false;
                            };
                            shell.connect_awake(&desk, result.as_ref(), attempt, w, cx)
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
        result: Option<&WorkspaceWake>,
        attempt: usize,
        w: &mut gpui::Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let source = desk.read(cx);
        let Some(target) = source.rejoining_guest() else {
            return false;
        };
        let authorized = self.can_resume(desk, cx);
        if authorized && matches!(result, Some(WorkspaceWake::Ready)) {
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
        let reason = match result {
            Some(WorkspaceWake::Paused(paused)) if authorized => paused.wake_failure(),
            _ => None,
        };
        desk.update(cx, |desk, cx| {
            desk.rejoin_failed(reason.unwrap_or(UNAVAILABLE), cx)
        });
        if !self.resetting {
            self.machines_changed(w, cx);
        }
        false
    }
}
