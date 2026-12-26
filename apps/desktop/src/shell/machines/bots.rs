mod connect;
mod inventory;
mod wake;
use super::Shell;
use crate::{
    desk::Desk,
    profile::sidebar::{BotAccess, Owner},
};
use desktop_bots::{BotListUpdate, BotSidebar};
use gpui::{App, Context, Entity};
pub(super) use inventory::Catalog;

impl Shell {
    pub(in crate::shell) fn watch_bot_lists(
        &self,
        desk: &Entity<Desk>,
        w: &mut gpui::Window,
        cx: &mut Context<Self>,
    ) {
        let owner = desk.read(cx).owner().clone();
        self.profile.update(cx, |profile, _| {
            if profile
                .preferences
                .sidebar
                .bot_lists_v1
                .forget_replaced(&owner)
            {
                profile.save();
            }
        });
        let sidebar = desk.read(cx).bot_list();
        cx.subscribe(&sidebar, Self::bot_list_changed).detach();
        cx.subscribe_in(&sidebar, w, Self::connect_saved_bot)
            .detach();
    }

    fn connected_bot_owners<'a>(&'a self, cx: &'a App) -> Vec<&'a Owner> {
        self.desks
            .iter()
            .filter_map(|entry| {
                let desk = entry.desk.read(cx);
                desk.participates_in_fleet().then(|| desk.owner())
            })
            .collect()
    }

    fn bot_access<'a>(
        &'a self,
        account: Option<&'a str>,
        connected: &'a [&'a Owner],
    ) -> BotAccess<'a> {
        BotAccess {
            account,
            access: self
                .machines
                .access
                .as_ref()
                .filter(|_| self.cloud.is_some()),
            connected,
            sandboxes: &self.machines.bot_guests.offers,
        }
    }

    fn bot_list_changed(
        &mut self,
        from: Entity<BotSidebar>,
        update: &BotListUpdate,
        cx: &mut Context<Self>,
    ) {
        if self.resetting {
            return;
        }
        let Some(sender) = self
            .desks
            .iter()
            .map(|s| s.desk.read(cx))
            .find(|d| d.bot_list() == from)
        else {
            return;
        };
        let Some(desk) = self
            .desks
            .iter()
            .map(|s| s.desk.read(cx))
            .find(|d| d.accepts_bot_list(update.connection))
        else {
            return;
        };
        if sender.bot_list() != desk.bot_list()
            && (!sender.participates_in_fleet() || !desk.participates_in_fleet())
        {
            return;
        }
        let owner = desk.owner().clone();
        let account = self
            .account
            .as_ref()
            .and_then(|view| view.read(cx).selection_scope());
        let mut lists = self
            .profile
            .read(cx)
            .preferences
            .sidebar
            .bot_lists_v1
            .clone();
        let connected = self.connected_bot_owners(cx);
        let access = self.bot_access(account.as_deref(), &connected);
        if lists.replace(&owner, &update.list, &access) {
            self.profile.update(cx, |profile, _| {
                profile.preferences.sidebar.bot_lists_v1 = lists;
                profile.save();
            });
            self.publish_saved_bots(cx);
        }
    }

    pub(super) fn publish_saved_bots(&self, cx: &mut Context<Self>) {
        let account = self
            .account
            .as_ref()
            .and_then(|view| view.read(cx).selection_scope());
        let connected = self.connected_bot_owners(cx);
        let access = self.bot_access(account.as_deref(), &connected);
        let lists = &self.profile.read(cx).preferences.sidebar.bot_lists_v1;
        let updates = self
            .desks
            .iter()
            .map(|server| {
                let desk = server.desk.read(cx);
                (desk.bot_list(), lists.for_desk(desk.owner(), &access))
            })
            .collect::<Vec<_>>();
        for (sidebar, lists) in updates {
            sidebar.update(cx, |sidebar, cx| sidebar.set_saved_bots(lists, cx));
        }
    }

    pub(in crate::shell) fn forget_bot_lists(
        &self,
        predicate: impl Fn(&Owner) -> bool,
        cx: &mut Context<Self>,
    ) {
        self.profile.update(cx, |profile, _| {
            if profile.preferences.sidebar.bot_lists_v1.remove(predicate) {
                profile.save();
            }
        });
    }
}
