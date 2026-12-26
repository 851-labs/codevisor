use super::{
    Desk, Destination,
    fleet::{PeerAction, PeerTarget},
    selection::bot_workspace,
};
use desktop_core::{ConnectionId, navigation::Navigation};
use gpui::{App, Context, Window};
use std::{cell::RefCell, rc::Rc};
use uuid::Uuid;

const LIMIT: usize = 100;

#[derive(Clone, Debug, PartialEq, Eq)]
enum Row {
    Workspace {
        target: Destination,
        archived: bool,
    },
    Bot {
        id: String,
        session: String,
        workspace: String,
    },
    Pending(Uuid),
}

enum Reopen<'a> {
    Workspace(&'a Destination),
    Bot(Destination),
    Pending(Uuid),
}

impl Row {
    fn resolve(
        &self,
        server: &str,
        nav: &Navigation,
        has_launch: impl FnOnce(Uuid) -> bool,
        has_bot: impl FnOnce(&str, &str) -> bool,
    ) -> Option<Reopen<'_>> {
        match self {
            Self::Pending(id) => has_launch(*id).then_some(Reopen::Pending(*id)),
            Self::Bot {
                id,
                session,
                workspace,
            } => {
                if !has_bot(id, session) {
                    return None;
                }
                bot_workspace(nav, server, session)
                    .filter(|target| target.workspace == *workspace)
                    .map(Reopen::Bot)
            }
            Self::Workspace { target, archived } => {
                let ws = nav.workspace(&target.workspace)?;
                (ws.server_id == server
                    && ws.is_archived == *archived
                    && !super::bots::in_bot_sidebar(ws, nav.project(&ws.project_id)?))
                .then_some(Reopen::Workspace(target))
            }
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
            _ => self.row == other.row,
        }
    }

    fn resolve(&self, desk: &Desk, cx: &App) -> Option<Reopen<'_>> {
        if desk.client.connection_id() != self.connection || desk.loading || desk.offline.is_some()
        {
            return None;
        }
        self.row.resolve(
            &desk.machine.id,
            &desk.nav,
            |id| desk.has_launch(id),
            |id, session| desk.active_bot_id(session, cx) == Some(id),
        )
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

    pub(super) fn available(&self, desk: &Desk, cx: &App) -> bool {
        self.current(&desk.history.0.borrow()) && self.visit.resolve(desk, cx).is_some()
    }
}

#[derive(Clone, Default)]
pub(crate) struct WindowHistory(Rc<RefCell<History>>);

impl WindowHistory {
    pub(super) fn replace_pane(
        &self,
        connection: ConnectionId,
        workspace: &str,
        old: &str,
        new: &str,
    ) {
        let mut history = self.0.borrow_mut();
        let mut changed = false;
        for visit in &mut history.visits {
            if visit.connection == connection
                && let Row::Workspace {
                    target,
                    archived: false,
                } = &mut visit.row
                && target.workspace == workspace
                && target.pane == old
            {
                target.pane = new.to_owned();
                changed = true;
            }
        }
        if changed {
            history.revision += 1;
        }
    }

    pub(super) fn is_switching(&self) -> bool {
        self.0.borrow().switching
    }

    pub(crate) fn switching(&self, switching: bool) {
        self.0.borrow_mut().switching = switching;
    }

    fn reopen(&self, index: usize, entry: &Selection, open: impl FnOnce() -> bool) {
        let previous = {
            let mut history = self.0.borrow_mut();
            if !entry.current(&history) || history.visits.get(index) != Some(&entry.visit) {
                return;
            }
            history.revision += 1;
            history.position.replace(index)
        };
        if !open() {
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
    pub(super) fn visit_selection(&self, cx: &App) {
        if self.loading {
            return;
        }
        let row = if let Some(id) = self.selected_launch() {
            Some(Row::Pending(id))
        } else if let Some(ws) = self.workspace() {
            if self.bots.is_some() {
                let Some(session) = ws.main_session_id.as_ref().filter(|_| !ws.is_archived) else {
                    return;
                };
                let Some(id) = self.active_bot_id(session, cx) else {
                    return;
                };
                Some(Row::Bot {
                    id: id.to_owned(),
                    session: session.clone(),
                    workspace: ws.id.clone(),
                })
            } else {
                Some(Row::Workspace {
                    target: Destination {
                        workspace: ws.id.clone(),
                        pane: self.layout().map(|l| l.focus.clone()).unwrap_or_default(),
                    },
                    archived: ws.is_archived,
                })
            }
        } else {
            None
        };
        let visit = row.map(|row| Visit {
            connection: self.client.connection_id(),
            row,
        });
        self.history.0.borrow_mut().visit(visit);
    }

    pub(super) fn history_index(&self, back: bool, cx: &App) -> Option<usize> {
        self.history.0.borrow().index(back, |entry| {
            self.sidebar_desk(entry.connection, cx)
                .is_some_and(|desk| entry.resolve(desk, cx).is_some())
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
        let Some(target) = entry.visit.resolve(self, cx) else {
            return;
        };
        self.history.clone().reopen(index, entry, || match target {
            Reopen::Pending(id) => {
                self.select_launch(id, window, cx);
                self.selected_launch() == Some(id)
            }
            Reopen::Bot(destination) => {
                self.navigate(Some(destination), window, cx);
                true
            }
            Reopen::Workspace(target) => {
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
mod tests;
