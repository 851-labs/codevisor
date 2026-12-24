mod discard;
mod recovery;
mod rows;
use super::{
    Desk, Launcher, Pane,
    fleet::{PeerAction, PeerTarget, PeerUpdate},
};
use crate::{
    drafts::Drafts,
    launch::{Origin, PendingSnapshot},
    profile::sidebar::Owner,
};
use desktop_core::ConnectionId;
use gpui::{App, Context, Entity, Window};
pub(super) use rows::PendingRow;
use uuid::Uuid;

struct Entry {
    id: Uuid,
    data: PendingSnapshot,
    view: Option<Entity<Launcher>>,
}

pub(super) struct Launches {
    entries: Vec<Entry>,
    pub(super) selected: Option<Uuid>,
}

impl Launches {
    pub(super) fn restore(owner: &Owner, store: &Drafts) -> Self {
        let storage = owner.chat_storage();
        let scope = owner.pending_scope();
        let entries = store
            .pending_snapshots(&storage, &scope)
            .into_iter()
            .map(|(id, data)| Entry {
                id,
                data,
                view: None,
            })
            .collect();
        Self {
            entries,
            selected: None,
        }
    }

    fn find(&self, id: Uuid) -> Option<&Entry> {
        self.entries.iter().find(|p| p.id == id)
    }

    fn position(&self, view: &Entity<Launcher>) -> Option<usize> {
        self.entries
            .iter()
            .position(|p| p.view.as_ref() == Some(view))
    }
}

impl Desk {
    pub(super) fn selected_launch(&self) -> Option<Uuid> {
        self.launches.selected
    }

    pub(super) fn clear_launch_selection(&mut self) {
        self.launches.selected = None;
    }

    pub(super) fn has_launch(&self, id: Uuid) -> bool {
        self.launches.find(id).is_some()
    }

    pub(super) fn launcher_title(&self) -> &str {
        self.selected_launch()
            .and_then(|id| self.launches.find(id))
            .map_or("New chat", |entry| &entry.data.title)
    }

    pub(super) fn active_launcher(&self) -> &Entity<Launcher> {
        self.selected_launch()
            .and_then(|id| self.launches.find(id))
            .and_then(|entry| entry.view.as_ref())
            .unwrap_or(&self.home)
    }

    pub(super) fn launchers(&self) -> impl Iterator<Item = &Entity<Launcher>> {
        std::iter::once(&self.home).chain(
            self.launches
                .entries
                .iter()
                .filter_map(|entry| entry.view.as_ref()),
        )
    }

    pub(crate) fn connection_failed(&self, device: &str, message: &str, cx: &mut App) {
        for view in self.launchers() {
            view.update(cx, |view, cx| view.connection_failed(device, message, cx));
        }
    }

    pub(super) fn select_launch(&mut self, id: Uuid, w: &mut Window, cx: &mut Context<Self>) {
        let Some(entry) = self
            .launches
            .entries
            .iter_mut()
            .find(|entry| entry.id == id)
        else {
            return;
        };
        if entry.view.is_none() {
            let scope = self.owner.pending_scope();
            let drafts = &self.profile.read(cx).drafts;
            let Some(saved) = drafts.pending_launch(&self.owner.chat_storage(), &scope, id) else {
                return;
            };
            let view = Self::launcher(
                self.client.clone(),
                &self.owner,
                &self.profile,
                &self.state,
                Origin::resume(scope, id, saved),
                w,
                cx,
            );
            entry.view = Some(view.clone());
            self.configure_launcher(&view, w, cx);
        }
        self.configure_mode(false, w, cx);
        self.cancel_selection();
        self.set_navigation(None, Some(id), w, cx);
    }

    pub(super) fn open_pending(
        &mut self,
        owner: ConnectionId,
        id: Uuid,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self
            .sidebar_desk(owner, cx)
            .is_some_and(|desk| desk.has_launch(id))
        {
            return;
        }
        if owner == self.client.connection_id() {
            self.select_launch(id, w, cx);
        } else {
            self.send_to_peer(
                PeerTarget {
                    connection: owner,
                    action: PeerAction::Pending(id),
                },
                cx,
            );
        }
    }

    pub(super) fn started_launch(
        &mut self,
        view: &Entity<Launcher>,
        id: Uuid,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if view != &self.home || self.has_launch(id) {
            return;
        }
        let Some(data) = view.read(cx).pending_snapshot(cx) else {
            return;
        };
        let foreground = self.visible
            && self.workspace().is_none()
            && self.bots.is_none()
            && self.selected_launch().is_none();
        self.launches.entries.insert(
            0,
            Entry {
                id,
                data,
                view: Some(view.clone()),
            },
        );
        self.replace_home(w, cx);
        if foreground {
            self.select_launch(id, w, cx);
        }
        self.launches_changed(cx);
    }

    pub(super) fn replace_home(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.home = Self::launcher(
            self.client.clone(),
            &self.owner,
            &self.profile,
            &self.state,
            None,
            w,
            cx,
        );
        self.configure_launcher(&self.home, w, cx);
    }

    pub(super) fn update_launch(&mut self, view: &Entity<Launcher>, cx: &mut Context<Self>) {
        if let Some(index) = self.launches.position(view)
            && let Some(snapshot) = view.read(cx).pending_snapshot(cx)
            && self.launches.entries[index].data != snapshot
        {
            self.launches.entries[index].data = snapshot;
            self.launches_changed(cx);
        }
    }

    fn launches_changed(&self, cx: &mut Context<Self>) {
        cx.emit(PeerUpdate::Sidebar);
        cx.notify();
    }

    pub(super) fn completed_launch(
        &mut self,
        view: &Entity<Launcher>,
        pane: &Pane,
        destination: ConnectionId,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(index) = self.launches.position(view) else {
            return false;
        };
        let entry = self.launches.entries.remove(index);
        let selected = self.selected_launch() == Some(entry.id);
        if selected {
            self.clear_launch_selection();
        }
        let reveal = selected
            && self.visible
            && self.pending.is_none()
            && self.bots.is_none()
            && self.workspace().is_none();
        if destination == self.client.connection_id() {
            if reveal {
                self.reveal_sent(pane, w, cx);
            } else {
                self.accept_background_chat(pane);
            }
        } else if let Some(peer) = self.peer(destination) {
            if reveal {
                self.send_to_peer(
                    PeerTarget {
                        connection: destination,
                        action: PeerAction::Sent(Box::new(pane.clone())),
                    },
                    cx,
                );
            } else {
                peer.update(cx, |desk, _| desk.accept_background_chat(pane));
            }
        }
        self.launches_changed(cx);
        true
    }

    pub(super) fn accept_background_chat(&mut self, pane: &Pane) {
        if let Some(session) = pane.session_id() {
            self.sent_sessions.insert(session.to_owned());
        }
        self.refresh();
    }
}
