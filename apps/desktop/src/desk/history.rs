use super::{
    Desk, Destination,
    fleet::{PeerAction, PeerTarget},
};
use desktop_core::{ConnectionId, navigation::Navigation};
use gpui::{App, Context, Window};
use std::{cell::RefCell, rc::Rc};
use uuid::Uuid;

const LIMIT: usize = 100;

#[derive(Clone, Debug, PartialEq, Eq)]
enum Row {
    Workspace { target: Destination, archived: bool },
    Pending(Uuid),
}

impl Row {
    fn available(
        &self,
        server: &str,
        nav: &Navigation,
        has_launch: impl FnOnce(Uuid) -> bool,
    ) -> bool {
        match self {
            Self::Pending(id) => has_launch(*id),
            Self::Workspace { target, archived } => nav
                .workspace(&target.workspace)
                .is_some_and(|ws| ws.server_id == server && ws.is_archived == *archived),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Visit {
    connection: ConnectionId,
    row: Row,
}

impl Visit {
    fn same_row(&self, other: &Self) -> bool {
        if self.connection != other.connection {
            return false;
        }
        match (&self.row, &other.row) {
            (Row::Pending(a), Row::Pending(b)) => a == b,
            (
                Row::Workspace {
                    target: a,
                    archived: a_archived,
                },
                Row::Workspace {
                    target: b,
                    archived: b_archived,
                },
            ) => a.workspace == b.workspace && a_archived == b_archived,
            _ => false,
        }
    }

    fn available(&self, desk: &Desk) -> bool {
        desk.client.connection_id() == self.connection
            && !desk.loading
            && desk.offline.is_none()
            && self
                .row
                .available(&desk.machine.id, &desk.nav, |id| desk.has_launch(id))
    }
}

#[derive(Clone)]
pub(crate) struct Selection {
    visit: Visit,
    revision: u64,
}

impl Selection {
    fn current(&self, history: &History) -> bool {
        !history.switching && self.revision == history.revision
    }

    pub(super) fn available(&self, desk: &Desk) -> bool {
        self.current(&desk.history.0.borrow()) && self.visit.available(desk)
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

    fn reopen(&self, index: usize, entry: &Selection, open: impl FnOnce(&Row) -> bool) {
        let previous = {
            let mut history = self.0.borrow_mut();
            if !entry.current(&history) || history.visits.get(index) != Some(&entry.visit) {
                return;
            }
            history.revision += 1;
            history.position.replace(index)
        };
        if !open(&entry.visit.row) {
            self.0.borrow_mut().position = previous;
        }
    }
}

#[derive(Default)]
pub(super) struct History {
    switching: bool,
    visits: Vec<Visit>,
    position: Option<usize>,
    revision: u64,
}

impl History {
    fn visit(&mut self, next: Option<Visit>) {
        if self.switching {
            return;
        }
        if self.position.map(|i| &self.visits[i]) == next.as_ref() {
            return;
        }
        self.revision += 1;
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

    fn index(&self, back: bool, mut available: impl FnMut(&Visit) -> bool) -> Option<usize> {
        if back {
            let stop = self.position.unwrap_or(self.visits.len());
            (0..stop).rev().find(|&i| available(&self.visits[i]))
        } else {
            (self.position? + 1..self.visits.len()).find(|&i| available(&self.visits[i]))
        }
    }

    fn selection(&self, index: usize) -> Selection {
        Selection {
            visit: self.visits[index].clone(),
            revision: self.revision,
        }
    }
}

impl Desk {
    pub(super) fn visit_selection(&mut self) {
        if self.loading {
            return;
        }
        let row = self.selected_launch().map(Row::Pending).or_else(|| {
            self.workspace().map(|ws| Row::Workspace {
                target: Destination {
                    workspace: ws.id.clone(),
                    pane: self.layout().map(|l| l.focus.clone()).unwrap_or_default(),
                },
                archived: ws.is_archived,
            })
        });
        let visit = row.map(|row| Visit {
            connection: self.client.connection_id(),
            row,
        });
        self.history.0.borrow_mut().visit(visit);
    }

    pub(super) fn history_index(&self, back: bool, cx: &App) -> Option<usize> {
        self.history.0.borrow().index(back, |entry| {
            self.sidebar_desk(entry.connection, cx)
                .is_some_and(|desk| entry.available(desk))
        })
    }

    pub(super) fn history(&mut self, back: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(index) = self.history_index(back, cx) else {
            return;
        };
        let entry = self.history.0.borrow().selection(index);
        if entry.visit.connection == self.client.connection_id() {
            self.reopen_history(index, &entry, window, cx);
        } else {
            self.send_to_peer(
                PeerTarget {
                    connection: entry.visit.connection,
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
        if !entry.available(self) {
            return;
        }
        self.history.clone().reopen(index, entry, |row| match row {
            Row::Pending(id) => {
                self.select_launch(*id, window, cx);
                self.selected_launch() == Some(*id)
            }
            Row::Workspace { target, .. } => {
                if self
                    .nav
                    .pane(&target.pane)
                    .is_some_and(|pane| pane.workspace_id == target.workspace)
                {
                    self.navigate(Some(target.clone()), window, cx);
                } else {
                    self.pick_workspace(&target.workspace, window, cx);
                }
                true
            }
        });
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

    fn row(workspace: &str, pane: &str) -> Visit {
        static ID: std::sync::OnceLock<ConnectionId> = std::sync::OnceLock::new();
        Visit {
            connection: *ID.get_or_init(connection),
            row: Row::Workspace {
                target: Destination {
                    workspace: workspace.into(),
                    pane: pane.into(),
                },
                archived: false,
            },
        }
    }

    fn launch(connection: ConnectionId, id: Uuid) -> Visit {
        Visit {
            connection,
            row: Row::Pending(id),
        }
    }

    #[test]
    fn launch_ids_are_distinct_from_workspace_ids_and_scoped_to_the_initiating_connection() {
        let id = Uuid::from_u128(7);
        let workspace = row(&id.to_string(), "main");
        let local = launch(workspace.connection, id);
        let peer = launch(connection(), id);
        let mut history = History::default();
        for visit in [&workspace, &local, &local, &peer] {
            history.visit(Some(visit.clone()));
        }
        assert_eq!(history.visits, [workspace, local, peer]);
    }

    #[test]
    fn reopening_a_pending_launch_keeps_forward_and_skips_finished_launches_both_ways() {
        let window = WindowHistory::default();
        let owner = connection();
        let first = launch(owner, Uuid::from_u128(1));
        let finished = Uuid::from_u128(2);
        let last = launch(owner, Uuid::from_u128(3));
        for visit in [first.clone(), launch(owner, finished), last.clone()] {
            window.0.borrow_mut().visit(Some(visit));
        }
        let nav = Navigation::default();
        let available = |visit: &Visit| visit.row.available("server", &nav, |id| id != finished);
        for (back, index, expected) in [(true, 0, first), (false, 2, last)] {
            assert_eq!(window.0.borrow().index(back, available), Some(index));
            let request = window.0.borrow().selection(index);
            window.reopen(index, &request, |row| {
                assert_eq!(row, &expected.row);
                window.0.borrow_mut().visit(Some(expected));
                true
            });
            assert_eq!(window.0.borrow().position, Some(index));
        }
        assert_eq!(window.0.borrow().visits.len(), 3);
    }

    #[test]
    fn failed_or_superseded_peer_selections_do_not_move_the_cursor() {
        let window = WindowHistory::default();
        window
            .0
            .borrow_mut()
            .visit(Some(launch(connection(), Uuid::from_u128(1))));
        window.0.borrow_mut().visit(Some(row("current", "main")));
        let failed = window.0.borrow().selection(0);
        window.reopen(0, &failed, |_| false);
        assert_eq!(window.0.borrow().position, Some(1));

        let queued = window.0.borrow().selection(0);
        window.0.borrow_mut().visit(Some(row("newer", "main")));
        window.reopen(0, &queued, |_| panic!("stale history changed desks"));
        assert_eq!(window.0.borrow().position, Some(2));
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
        let valid = |s: &Visit| *s != row("closed", "tool");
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
        let Row::Workspace { archived: flag, .. } = &mut archived.row else {
            unreachable!()
        };
        *flag = true;
        h.visit(Some(archived));
        assert_eq!(h.visits.len(), LIMIT);
        assert_eq!(h.visits[0], row("5", "main"));
        assert_eq!(h.position, Some(LIMIT - 1));
    }
}
