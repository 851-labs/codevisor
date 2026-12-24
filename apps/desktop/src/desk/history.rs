use super::{
    Desk, Destination,
    fleet::{PeerAction, PeerTarget},
};
use desktop_core::ConnectionId;
use gpui::{App, Context, Window};
use std::{cell::RefCell, rc::Rc};

const LIMIT: usize = 100;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Selection {
    connection: ConnectionId,
    target: Destination,
    archived: bool,
}

impl Selection {
    fn same_row(&self, other: &Self) -> bool {
        self.connection == other.connection
            && self.target.workspace == other.target.workspace
            && self.archived == other.archived
    }

    pub(super) fn available(&self, desk: &Desk) -> bool {
        desk.client.connection_id() == self.connection
            && !desk.loading
            && desk.offline.is_none()
            && desk
                .nav
                .workspace(&self.target.workspace)
                .is_some_and(|ws| {
                    ws.server_id == desk.machine.id && ws.is_archived == self.archived
                })
    }

    fn reopen(&self, desk: &Desk) -> Option<Destination> {
        if !self.available(desk) {
            return None;
        }
        let mut target = self.target.clone();
        if desk
            .nav
            .pane(&target.pane)
            .is_none_or(|pane| pane.workspace_id != target.workspace)
        {
            target.pane = desk
                .state
                .layouts
                .get(&target.workspace)
                .map(|layout| layout.focus.clone())
                .unwrap_or_default();
        }
        Some(target)
    }
}

#[derive(Clone, Default)]
pub(crate) struct WindowHistory(Rc<RefCell<History>>);

impl WindowHistory {
    pub(super) fn is_switching(&self) -> bool {
        self.0.borrow().switching
    }

    pub(crate) fn switching(&self, switching: bool) {
        self.0.borrow_mut().switching = switching;
    }
}

#[derive(Default)]
pub(super) struct History {
    switching: bool,
    visits: Vec<Selection>,
    position: Option<usize>,
}

impl History {
    fn visit(&mut self, next: Option<Selection>) {
        if self.switching {
            return;
        }
        if let Some(position) = self.position {
            if let Some(next) = &next
                && self.visits[position].same_row(next)
            {
                self.visits[position] = next.clone();
                return;
            }
            self.visits.truncate(position + 1);
        }
        let Some(next) = next else {
            self.position = None;
            return;
        };
        if self.visits.last().is_some_and(|last| last.same_row(&next)) {
            self.visits.pop();
        }
        self.visits.push(next);
        if self.visits.len() > LIMIT {
            self.visits.remove(0);
        }
        self.position = Some(self.visits.len() - 1);
    }

    fn index(&self, back: bool, mut available: impl FnMut(&Selection) -> bool) -> Option<usize> {
        if back {
            let stop = self.position.unwrap_or(self.visits.len());
            (0..stop).rev().find(|&i| available(&self.visits[i]))
        } else {
            (self.position? + 1..self.visits.len()).find(|&i| available(&self.visits[i]))
        }
    }
}

impl Desk {
    pub(super) fn visit_selection(&mut self) {
        if self.loading {
            return;
        }
        let visit = self.workspace().map(|ws| Selection {
            connection: self.client.connection_id(),
            target: Destination {
                workspace: ws.id.clone(),
                pane: self.layout().map(|l| l.focus.clone()).unwrap_or_default(),
            },
            archived: ws.is_archived,
        });
        self.history.0.borrow_mut().visit(visit);
    }

    pub(super) fn history_index(&self, back: bool, cx: &App) -> Option<usize> {
        self.history.0.borrow().index(back, |entry| {
            if entry.connection == self.client.connection_id() {
                entry.available(self)
            } else {
                self.peer(entry.connection)
                    .is_some_and(|desk| entry.available(desk.read(cx)))
            }
        })
    }

    pub(super) fn history(&mut self, back: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(index) = self.history_index(back, cx) else {
            return;
        };
        let entry = self.history.0.borrow().visits[index].clone();
        if entry.connection == self.client.connection_id() {
            self.reopen_history(index, &entry, window, cx);
        } else {
            self.send_to_peer(
                PeerTarget {
                    connection: entry.connection,
                    action: PeerAction::History(index, entry),
                },
                cx,
            );
        }
    }

    pub(super) fn reopen_history(
        &mut self,
        index: usize,
        entry: &Selection,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(target) = entry.reopen(self) else {
            return;
        };
        if self.history.0.borrow().visits.get(index) != Some(entry) {
            return;
        }
        self.history.0.borrow_mut().position = Some(index);
        self.navigate(Some(target), window, cx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn connection() -> ConnectionId {
        desktop_core::Client::new("http://127.0.0.1:1234", None)
            .unwrap()
            .connection_id()
    }

    fn row(workspace: &str, pane: &str) -> Selection {
        static ID: std::sync::OnceLock<ConnectionId> = std::sync::OnceLock::new();
        Selection {
            connection: *ID.get_or_init(connection),
            target: Destination {
                workspace: workspace.into(),
                pane: pane.into(),
            },
            archived: false,
        }
    }

    #[test]
    fn matching_workspace_ids_on_two_connections_are_distinct_and_switching_skips_the_previous_selection()
     {
        let mut history = History::default();
        let first = row("same", "main");
        let mut second = first.clone();
        second.connection = connection();
        history.visit(Some(first.clone()));
        history.switching = true;
        history.visit(Some(row("intermediate", "main")));
        history.switching = false;
        history.visit(Some(second.clone()));
        assert_eq!(history.visits, [first, second]);
        history.visit(None);
        assert_eq!(history.index(true, |_| true), Some(1));
        assert_eq!(
            history.index(true, |item| item.connection
                == row("same", "main").connection),
            Some(0)
        );
    }

    #[test]
    fn returning_to_a_workspace_reopens_its_last_split_without_losing_forward() {
        let mut history = History::default();
        history.visit(Some(row("start", "main")));
        history.visit(Some(row("one", "main")));
        history.visit(Some(row("one", "terminal")));
        history.visit(Some(row("two", "main")));
        assert_eq!(history.visits.len(), 3);
        history.position = history.index(true, |_| true);
        assert_eq!(
            history.visits[history.position.unwrap()],
            row("one", "terminal")
        );
        history.visit(Some(row("one", "file")));
        assert_eq!(history.index(false, |_| true), Some(2));
        history.visit(Some(row("three", "main")));
        assert!(history.index(false, |_| true).is_none());
        assert_eq!(history.visits[1], row("one", "file"));
        assert_eq!(history.visits[2], row("three", "main"));
    }

    #[test]
    fn history_skips_unavailable_targets_in_both_directions_and_after_leaving() {
        let mut h = History::default();
        h.visit(Some(row("start", "main")));
        h.visit(Some(row("closed", "tool")));
        h.visit(Some(row("open", "main")));
        h.visit(None);
        let valid = |s: &Selection| *s != row("closed", "tool");
        assert_eq!(h.index(true, valid), Some(2));
        assert!(h.index(false, valid).is_none());
        h.position = Some(2);
        assert_eq!(h.index(true, valid), Some(0));
        h.position = Some(0);
        assert_eq!(h.index(false, valid), Some(2));
        assert!(h.index(false, |_| false).is_none());
        h.visit(None);
        assert_eq!(h.visits, [row("start", "main")]);
    }

    #[test]
    fn active_and_archived_destinations_are_distinct_and_history_is_bounded() {
        let mut h = History::default();
        for n in 0..LIMIT + 4 {
            h.visit(Some(row(&n.to_string(), "main")));
        }
        let mut archived = h.visits.last().unwrap().clone();
        archived.archived = true;
        h.visit(Some(archived));
        assert_eq!(h.visits.len(), LIMIT);
        assert_eq!(h.visits[0], row("5", "main"));
        assert_eq!(h.position, Some(LIMIT - 1));
    }
}
