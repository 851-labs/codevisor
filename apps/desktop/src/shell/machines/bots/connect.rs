use super::Shell;
use crate::desk::Desk;
use desktop_bots::{BotSidebar, ConnectBot};
use gpui::{App, Context, Entity, Window};

impl Shell {
    pub(super) fn connect_saved_bot(
        &mut self,
        sender: &Entity<BotSidebar>,
        request: &ConnectBot,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.resetting || self.showing_account {
            return;
        }
        let Some(index) = self.current else {
            return;
        };
        let desk = self.desks[index].desk.clone();
        let source = desk.read(cx);
        if source.bot_list() != *sender || !source.can_rejoin(cx, request) {
            return;
        }
        let Some(account) = self.account.clone().filter(|_| self.cloud.is_some()) else {
            return;
        };
        let scope = account.read(cx).selection_scope();
        let connected = self.connected_bot_owners(cx);
        let access = self.bot_access(scope.as_deref(), &connected);
        let offered = self
            .profile
            .read(cx)
            .preferences
            .sidebar
            .bot_lists_v1
            .for_desk(source.owner(), &access)
            .iter()
            .any(|list| list.offers(request));
        let device = &request.machine.device;
        let available = offered
            && self.machines.opening.is_none()
            && !self.machines.reconnect.explicit_pending()
            && !self.machines.connecting(device)
            && self
                .desks
                .iter()
                .all(|other| other.device.as_ref() != Some(device))
            && self.bot_machine_current(request, cx);

        if available {
            if request.machine.sandbox.is_some() {
                if self.resume_bot_guest(&desk, request, w, cx) {
                    return;
                }
            } else if account.update(cx, |pane, cx| {
                pane.machine_access().is_some_and(|access| {
                    access.connectable.contains(device)
                        && access.verified_keys.get(device) == Some(&request.machine.verified_key)
                }) && pane.connect_machine(device, None, cx)
            }) {
                self.machines.cancel_return();
                self.machines.reconnect.dialing.insert(device.clone());
                desk.update(cx, |desk, cx| desk.begin_rejoin(request.clone(), None, cx));
                return;
            }
        }
        desk.update(cx, |desk, cx| {
            desk.rejoin_failed(
                "Can’t connect to this bot right now. Check its machine and try again.",
                cx,
            )
        });
    }

    pub(super) fn bot_machine_current(&self, request: &ConnectBot, cx: &App) -> bool {
        let Some(account) = self.account.as_ref().filter(|_| self.cloud.is_some()) else {
            return false;
        };
        let machine = &request.machine;
        let pane = account.read(cx);
        pane.selection_scope().as_ref() == Some(&machine.account)
            && self.machines.access.as_ref().is_some_and(|access| {
                access.verified_keys.get(&machine.device) == Some(&machine.verified_key)
                    && !access.changed_keys.contains(&machine.device)
                    && access.sandboxes.contains_key(&machine.device) == machine.sandbox.is_some()
                    && access.local_device_id.as_ref() != Some(&machine.device)
            })
    }

    pub(in crate::shell) fn continue_bot_connection(
        &self,
        desk: &Entity<Desk>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(request) = desk.read(cx).reconnecting_bot() else {
            return false;
        };
        let device = &request.machine.device;
        let approved = self.bot_machine_current(request, cx)
            && desk
                .read(cx)
                .rejoining_guest()
                .is_none_or(|target| self.guest_current(request, target, cx))
            && (desk.read(cx).waiting_for_guest()
                || self.machines.connecting(device)
                || self.desks.iter().any(|server| {
                    server.device.as_ref() == Some(device)
                        && server.desk.read(cx).owner().matches_bot_machine(request)
                }));
        desk.update(cx, |desk, cx| {
            if approved {
                if !desk.waiting_for_guest() {
                    desk.finish_rejoin(window, cx);
                }
            } else {
                desk.rejoin_failed(
                    "Couldn’t verify the bot’s machine. Review Machines and try again.",
                    cx,
                );
            }
        });
        true
    }
}
