use super::{Desk, groups::Source};
use crate::profile::{Grouping, ServerState, sidebar::workspaces::Offer};
use desktop_core::{ConnectionId, navigation::Navigation, sections::Sections};
use gpui::{App, Context};
use std::collections::HashSet;

#[cfg(test)]
mod tests;

impl Desk {
    pub(crate) fn searchable_workspaces<'a>(
        desks: impl Iterator<Item = &'a Self>,
    ) -> HashSet<(&'a str, &'a str)> {
        let sources = desks
            .map(|desk| (desk.machine.id.as_str(), &desk.nav, &desk.state))
            .collect::<Vec<_>>();
        let tree = super::tree::Tree::build(&sources, None);
        tree.rows(&tree.roots)
            .into_iter()
            .map(|(ws, _)| super::tree::key(ws))
            .chain(tree.archived.iter().map(|ws| super::tree::key(ws)))
            .collect()
    }

    pub(in crate::desk) fn sidebar_desks<'a>(
        &'a self,
        cx: &'a App,
    ) -> impl Iterator<Item = &'a Desk> {
        std::iter::once(self).chain(self.peers.iter().filter_map(move |peer| {
            let candidate = peer.desk.upgrade()?.read(cx);
            (peer.connection == candidate.client.connection_id()
                && peer.machine.id == candidate.machine.id
                && !candidate.loading
                && candidate.offline.is_none()
                && self
                    .routes
                    .approved(&candidate.machine.id, &candidate.client)
                && self.routes.approved(&self.machine.id, &self.client))
            .then_some(candidate)
        }))
    }

    pub(in crate::desk) fn sidebar_desk<'a>(
        &'a self,
        connection: ConnectionId,
        cx: &'a App,
    ) -> Option<&'a Self> {
        self.sidebar_desks(cx)
            .find(|desk| desk.client.connection_id() == connection)
    }

    pub(super) fn unambiguous_member(&self, id: &str, cx: &App) -> bool {
        let peers = self
            .sidebar_desks(cx)
            .filter(|desk| desk.client.connection_id() != self.client.connection_id())
            .map(|desk| (desk.machine.id.as_str(), &desk.nav));
        sole_owner(&self.machine.id, id, peers, self.workspace_offers())
    }

    pub(super) fn sidebar_sources<'a>(&'a self, cx: &'a App) -> Vec<Source<'a>> {
        self.sidebar_desks(cx)
            .map(|desk| Source {
                nav: &desk.nav,
                state: &desk.state,
                machine: &desk.machine,
                local: desk.sidebar_local(),
                sandbox: desk.sandbox_group(),
                sections: &desk.sections.data,
            })
            .collect()
    }

    pub(super) fn sidebar_host<'a>(&'a self, cx: &'a App) -> &'a Self {
        let local = self
            .routes
            .local
            .as_ref()
            .map(|client| client.connection_id());
        self.sidebar_desks(cx)
            .min_by_key(|desk| {
                (
                    Some(desk.client.connection_id()) != local,
                    desk.machine.id.as_str(),
                )
            })
            .unwrap_or(self)
    }

    pub(super) fn sidebar_grouping(&self, cx: &App) -> Grouping {
        self.sidebar_host(cx)
            .state
            .effective_grouping(&self.sidebar_sources(cx), self.workspace_offers())
    }

    pub(super) fn edit_sidebar(
        &mut self,
        cx: &mut Context<Self>,
        edit: impl FnOnce(&mut ServerState),
    ) {
        let host = self.sidebar_host(cx).client.connection_id();
        if host == self.client.connection_id() {
            edit(&mut self.state);
            self.save_sidebar(cx);
        } else if let Some(peer) = self.peer(host) {
            peer.update(cx, |desk, cx| {
                edit(&mut desk.state);
                desk.save_sidebar(cx);
                cx.notify();
            });
        }
        cx.notify();
    }

    pub(super) fn sidebar_sections(&self, cx: &App) -> Sections {
        Sections::merged(self.sidebar_desks(cx).map(|desk| &desk.sections.data))
    }
}

fn sole_owner<'a>(
    owner: &str,
    id: &str,
    peers: impl Iterator<Item = (&'a str, &'a Navigation)>,
    offers: &[Offer],
) -> bool {
    let mut live = HashSet::new();
    for (server, nav) in peers {
        if nav.workspace(id).is_some() {
            return false;
        }
        live.insert(server);
    }

    !offers.iter().any(|offer| {
        let server = offer.owner().server.as_str();
        server != owner
            && !live.contains(server)
            && offer
                .rows()
                .iter()
                .any(|row| row.id.eq_ignore_ascii_case(id))
    })
}

impl ServerState {
    pub(super) fn effective_grouping(&self, sources: &[Source<'_>], offers: &[Offer]) -> Grouping {
        if self.grouping_explicit || self.grouping != Grouping::Flat {
            return self.grouping;
        }
        let Some(active) = sources.first() else {
            return Grouping::Flat;
        };
        let server = &active.machine.id;
        let multiple = sources.iter().any(|source| {
            source.machine.id != *server
                || source.local.as_ref().is_some_and(|local| local.multiple)
        });
        let offline = offers
            .iter()
            .any(|offer| offer.owner().server != *server && !offer.rows().is_empty());
        if multiple || offline {
            Grouping::Machine
        } else {
            Grouping::Flat
        }
    }
}
