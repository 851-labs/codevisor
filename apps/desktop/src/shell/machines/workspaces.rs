use super::Shell;
use crate::{
    desk::{Desk, Restore, SidebarSymbols, WorkspaceIndexUpdate},
    profile::sidebar::{
        projects::Fleet,
        workspaces::{Index, Offer, Request},
    },
};
use gpui::{App, Context, Entity};
use std::{collections::HashSet, rc::Rc};

const UNAVAILABLE: &str = "This workspace is no longer available. Check Machines and try again.";
const DISCONNECTED: &str = "Couldn’t connect to the machine. Check Machines and try again.";

impl Shell {
    fn workspace_index(&self, cx: &App) -> Index {
        self.profile
            .read(cx)
            .preferences
            .sidebar
            .workspace_search_v1
            .clone()
    }

    fn save_workspace_index(&self, index: Index, cx: &mut App) {
        if self
            .profile
            .read(cx)
            .preferences
            .sidebar
            .workspace_search_v1
            != index
        {
            self.profile.update(cx, |profile, _| {
                profile.preferences.sidebar.workspace_search_v1 = index;
                profile.save();
            });
        }
    }

    pub(in crate::shell) fn workspace_index_changed(
        &mut self,
        source: Entity<Desk>,
        _: &WorkspaceIndexUpdate,
        cx: &mut Context<Self>,
    ) {
        if !self.resetting
            && self.desks.iter().any(|entry| entry.desk == source)
            && source.read(cx).participates_in_fleet()
        {
            self.publish_workspace_search(cx);
        }
    }

    fn searchable<'a>(&'a self, cx: &'a App) -> HashSet<(&'a str, &'a str)> {
        Desk::searchable_workspaces(
            self.desks
                .iter()
                .map(|entry| entry.desk.read(cx))
                .filter(|desk| {
                    desk.participates_in_fleet() && desk.verified_navigation().is_some()
                }),
        )
    }

    fn collect_workspace_search(&self, fleet: &Fleet, index: &mut Index, cx: &App) -> Rc<[Offer]> {
        index.reconcile(fleet);
        if fleet
            .online
            .iter()
            .any(|(scope, _)| scope.owner().device().is_some())
        {
            let visible = self.searchable(cx);
            for entry in &self.desks {
                let desk = entry.desk.read(cx);
                if let Some(nav) = desk.verified_navigation() {
                    index.observe(fleet, desk.connected_client().connection_id(), nav, |ws| {
                        visible.contains(&(ws.server_id.as_str(), ws.id.as_str()))
                    });
                }
            }
        }
        index.offers(fleet).into()
    }

    pub(super) fn publish_workspace_search(&self, cx: &mut Context<Self>) {
        let mut index = self.workspace_index(cx);
        let (offers, symbols) = self
            .verified_fleet(cx)
            .map(|fleet| {
                let offers = self.collect_workspace_search(&fleet, &mut index, cx);
                let symbols = SidebarSymbols::new(&fleet, &offers);
                (offers, symbols)
            })
            .unwrap_or_default();
        self.save_workspace_index(index, cx);
        for server in &self.desks {
            let desk = server.desk.read(cx);
            let (next, icons) = if desk.participates_in_fleet() && !self.resetting {
                (offers.clone(), symbols.clone())
            } else {
                Default::default()
            };
            if desk.workspace_offers() != next.as_ref() || desk.sidebar_symbols() != &icons {
                server.desk.update(cx, |desk, cx| {
                    desk.set_sidebar_symbols(icons, cx);
                    desk.set_workspace_offers(next, cx);
                });
            }
        }
    }

    fn workspace_access<'a>(&'a self, request: &Request, cx: &App) -> Option<Fleet<'a>> {
        let account = self.account.as_ref()?.read(cx);
        let fleet = self.verified_fleet(cx)?;
        (account.selection_scope().as_deref() == Some(fleet.account)
            && account.machine_access().as_ref() == Some(fleet.access)
            && request.allowed(&fleet))
        .then_some(fleet)
    }

    pub(in crate::shell) fn connect_saved_workspace(
        &mut self,
        source: &Entity<Desk>,
        request: &Request,
        cx: &mut Context<Self>,
    ) {
        let Some(login) = self.cloud.as_ref().map(|c| c.machines.clone()) else {
            return;
        };
        let Some(account) = self.account.clone() else {
            return;
        };
        let desk = source.read(cx);
        if !desk.accepts_workspace_connection() || self.showing_account || self.resetting {
            return;
        }
        let device = request.device();
        let offered = desk
            .workspace_offers()
            .iter()
            .any(|offer| offer.contains(request))
            && self.workspace_access(request, cx).is_some_and(|fleet| {
                self.workspace_index(cx)
                    .offers(&fleet)
                    .iter()
                    .any(|offer| offer.contains(request))
            });
        if !offered || self.machines.opening.is_some() || self.machines.reconnect.explicit_pending()
        {
            source.update(cx, |desk, cx| {
                desk.workspace_connection_failed(UNAVAILABLE, cx)
            });
            return;
        }
        let active = self
            .desks
            .iter()
            .any(|entry| entry.device.as_deref() == Some(device));
        if !active && !self.machines.connecting(device) {
            let started = account.update(cx, |pane, cx| {
                pane.machine_access()
                    .is_some_and(|access| access.connectable.contains(device))
                    && pane.connect_machine(device, None, cx)
            });
            if !started {
                source.update(cx, |desk, cx| {
                    desk.workspace_connection_declined(request, cx)
                });
                return;
            }
            self.machines.reconnect.dialing.insert(device.into());
        }
        self.machines.cancel_return();
        source.update(cx, |desk, cx| {
            desk.begin_workspace_connection(request.clone(), login, cx)
        });
    }

    fn resolve_connected_workspace(
        &self,
        source: &Desk,
        request: &Request,
        cx: &App,
    ) -> Result<Option<Restore>, &'static str> {
        let fleet = self.workspace_access(request, cx).ok_or(UNAVAILABLE)?;
        let device = request.device();
        let mut peers = self
            .desks
            .iter()
            .filter(|entry| entry.device.as_deref() == Some(device));
        let Some(peer) = peers.next() else {
            return self
                .machines
                .connecting(device)
                .then_some(None)
                .ok_or(DISCONNECTED);
        };
        let desk = peer.desk.read(cx);
        let connection = desk.connected_client().connection_id();
        if peers.next().is_some() || !source.recognizes_peer(connection, &peer.desk, cx) {
            return Err(UNAVAILABLE);
        }
        let Some(nav) = desk.verified_navigation() else {
            return Ok(None);
        };
        let visible = self.searchable(cx);
        if !request.verified_on(&fleet, connection)
            || !request.matches(nav, |ws| {
                visible.contains(&(ws.server_id.as_str(), ws.id.as_str()))
            })
        {
            return Err(UNAVAILABLE);
        }
        desk.workspace_restore(request).map(Some).ok_or(UNAVAILABLE)
    }

    pub(in crate::shell) fn connected_workspace_plan(
        &self,
        source: &Entity<Desk>,
        cx: &mut Context<Self>,
    ) -> Option<Restore> {
        let desk = source.read(cx);
        let request = desk.connecting_workspace()?;
        if !desk.accepts_workspace_connection()
            || !self
                .cloud
                .as_ref()
                .is_some_and(|cloud| desk.workspace_login_matches(&cloud.machines))
        {
            source.update(cx, |desk, cx| desk.cancel_workspace_connection(cx));
            return None;
        }
        match self.resolve_connected_workspace(desk, request, cx) {
            Ok(plan) => plan,
            Err(message) => {
                source.update(cx, |desk, cx| desk.workspace_connection_failed(message, cx));
                None
            }
        }
    }
}
