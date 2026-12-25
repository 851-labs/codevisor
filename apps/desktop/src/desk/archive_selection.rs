use super::{
    Desk, ServerState,
    fleet::{PeerAction, PeerTarget},
};
use desktop_core::{ConnectionId, navigation::Workspace};
use gpui::{Context, Window};
use std::collections::HashSet;

pub(super) type Candidate<'a> = (Option<ConnectionId>, &'a str);
type Neighbor = (Option<ConnectionId>, String);

pub(super) enum ArchiveSelection {
    Inactive,
    ArchivedHelper {
        workspace: Box<Workspace>,
        bot: Option<String>,
    },
    Active {
        workspace: String,
        server: String,
        neighbors: Vec<Neighbor>,
    },
}

enum SelectionChange {
    Keep,
    Replace(Option<Neighbor>),
}

impl Desk {
    pub(super) fn archive_selection(&self, cx: &gpui::App) -> ArchiveSelection {
        if let Some(ws) = self.workspace().filter(|ws| ws.is_archived)
            && self.nav.project(&ws.project_id).is_some_and(|p| p.is_bot)
        {
            return ArchiveSelection::ArchivedHelper {
                workspace: Box::new(ws.clone()),
                bot: self.helper_home(ws, cx).map(str::to_owned),
            };
        }
        ArchiveSelection::capture(self.workspace(), || self.active_workspace_sections(cx))
    }

    pub(super) fn did_archive(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        match self.archive_selection(cx).requested(id) {
            SelectionChange::Keep => {}
            SelectionChange::Replace(Some((None, next))) => self.pick_workspace(&next, window, cx),
            SelectionChange::Replace(Some((Some(connection), id))) => {
                self.send_to_peer(
                    PeerTarget {
                        connection,
                        action: PeerAction::Workspace(id),
                    },
                    cx,
                );
            }
            SelectionChange::Replace(None) => self.navigate(None, window, cx),
        }
    }

    pub(super) fn reconcile_archive(
        &mut self,
        selection: ArchiveSelection,
        cx: &mut Context<Self>,
    ) -> bool {
        if let ArchiveSelection::ArchivedHelper { workspace, bot } = &selection
            && let Some(current) = self
                .workspace()
                .filter(|current| current.id == workspace.id && !current.is_archived)
        {
            let page = super::archived::restored_helper(workspace, current)
                .zip(bot.as_deref())
                .and_then(|(session, bot)| self.restored_agent_page(session, bot, cx));
            self.state.selected = page.map(|target| {
                self.state
                    .layouts
                    .entry(target.workspace.clone())
                    .or_default()
                    .select(&target.pane);
                target.workspace
            });
            if self.state.selected.is_none() && self.visible {
                self.notice = Some("The restored agent isn’t available from its bot yet.".into());
            }
            self.unpin_archived(cx);
            self.forget_archived_sections(cx);
            return true;
        }
        let change = selection.after_sync(self.workspace(), || self.active_workspace_sections(cx));
        if let SelectionChange::Replace(Some((Some(connection), id))) = &change
            && self.visible
        {
            self.send_to_peer(
                PeerTarget {
                    connection: *connection,
                    action: PeerAction::Workspace(id.clone()),
                },
                cx,
            );
        }
        let moved = change.apply(&mut self.state);
        self.unpin_archived(cx);
        self.forget_archived_sections(cx);
        moved
    }

    pub(super) fn unpin_archived(&mut self, cx: &mut Context<Self>) {
        if remove_archived_pins(&mut self.state, &self.nav.workspaces) {
            self.save_sidebar(cx);
            cx.notify();
        }
    }
}

impl ArchiveSelection {
    fn capture<'a>(
        selected: Option<&Workspace>,
        sections: impl FnOnce() -> Vec<Vec<Candidate<'a>>>,
    ) -> Self {
        let Some(ws) = selected.filter(|ws| !ws.is_archived) else {
            return Self::Inactive;
        };
        let sections = sections();
        let Some((index, row)) = sections.iter().enumerate().find_map(|(i, group)| {
            group
                .iter()
                .position(|&(peer, id)| peer.is_none() && id == ws.id)
                .map(|row| (i, row))
        }) else {
            return Self::Inactive;
        };

        let group = &sections[index];
        let below = group[row + 1..].iter();
        let above = group[..row].iter().rev();
        let later = sections[index + 1..].iter().flatten();
        let earlier = sections[..index].iter().flatten().rev();
        let neighbors = below
            .chain(above)
            .chain(later)
            .chain(earlier)
            .filter(|(peer, id)| peer.is_some() || *id != ws.id)
            .map(|(peer, id)| (*peer, (*id).to_owned()))
            .collect();
        Self::Active {
            workspace: ws.id.clone(),
            server: ws.server_id.clone(),
            neighbors,
        }
    }

    fn requested(self, id: &str) -> SelectionChange {
        match self {
            Self::Active {
                workspace,
                neighbors,
                ..
            } if workspace == id => SelectionChange::Replace(neighbors.into_iter().next()),
            _ => SelectionChange::Keep,
        }
    }

    fn after_sync<'a>(
        self,
        selected: Option<&Workspace>,
        sections: impl FnOnce() -> Vec<Vec<Candidate<'a>>>,
    ) -> SelectionChange {
        let Self::Active {
            workspace,
            server,
            neighbors,
        } = self
        else {
            return SelectionChange::Keep;
        };
        let Some(ws) = selected else {
            return SelectionChange::Keep;
        };
        if !ws.is_archived || ws.id != workspace || ws.server_id != server {
            return SelectionChange::Keep;
        }

        let active: HashSet<_> = sections().into_iter().flatten().collect();
        let next = neighbors
            .into_iter()
            .find(|(peer, id)| active.contains(&(*peer, id.as_str())));
        SelectionChange::Replace(next)
    }
}

impl SelectionChange {
    fn apply(self, state: &mut ServerState) -> bool {
        let Self::Replace(next) = self else {
            return false;
        };
        state.selected = next.and_then(|(peer, id)| peer.is_none().then_some(id));
        true
    }
}

fn remove_archived_pins(state: &mut ServerState, workspaces: &[Workspace]) -> bool {
    if state.pinned.is_empty() {
        return false;
    }
    let before = state.pinned.len();
    for ws in workspaces.iter().filter(|ws| ws.is_archived) {
        state.pinned.remove(&ws.id);
    }
    state.pinned.len() != before
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::{Direction, Layout};
    use serde_json::json;

    fn local<'a>(groups: Vec<Vec<&'a str>>) -> Vec<Vec<Candidate<'a>>> {
        groups
            .into_iter()
            .map(|rows| rows.into_iter().map(|id| (None, id)).collect())
            .collect()
    }

    fn workspace(id: &str, archived: bool) -> Workspace {
        serde_json::from_value(json!({
            "id": id, "name": id, "handle": id, "projectId": "p",
            "serverId": "host", "isArchived": archived, "createdAt": ""
        }))
        .unwrap()
    }

    #[test]
    fn menu_archive_chooses_the_next_row_then_the_previous_row_before_leaving_a_section() {
        let rows = || local(vec![vec!["p", "q"], vec!["a", "b", "c"], vec!["z"]]);
        for (selected, expected) in [("b", "c"), ("c", "b"), ("z", "c")] {
            let ws = workspace(selected, false);
            let change = ArchiveSelection::capture(Some(&ws), rows).requested(selected);
            assert!(matches!(change, SelectionChange::Replace(Some((None,id))) if id == expected));
        }

        let ws = workspace("a", false);
        let capture = || ArchiveSelection::capture(Some(&ws), rows);
        assert!(matches!(capture().requested("b"), SelectionChange::Keep));
        let last = ArchiveSelection::capture(Some(&ws), || local(vec![vec!["a"]]));
        assert!(matches!(
            last.requested("a"),
            SelectionChange::Replace(None)
        ));
    }

    #[test]
    fn archive_neighbors_distinguish_duplicate_ids_and_ignore_replaced_connections() {
        let connection = || {
            desktop_core::Client::new("http://127.0.0.1:3001", None)
                .unwrap()
                .connection_id()
        };
        let first = connection();
        let second = connection();
        let before = workspace("a", false);
        let after = workspace("a", true);
        let rows = |peer| {
            vec![vec![
                (Some(peer), "a"),
                (None, "a"),
                (Some(peer), "b"),
                (None, "c"),
            ]]
        };
        let selection = || ArchiveSelection::capture(Some(&before), || rows(first));
        let requested = selection().requested("a");
        assert!(
            matches!(requested,SelectionChange::Replace(Some((Some(owner),ref id))) if owner == first && id == "b")
        );
        let synced = selection().after_sync(Some(&after), || rows(second));
        assert!(matches!(synced,SelectionChange::Replace(Some((None,ref id))) if id == "c"));
    }

    #[test]
    fn a_batch_archive_skips_departed_neighbors_in_the_original_sidebar_order() {
        let before = workspace("b", false);
        let after = workspace("b", true);
        let rows = || {
            local(vec![
                vec!["p", "q"],
                vec!["a", "b", "c", "d"],
                vec!["y", "z"],
            ])
        };
        for (remaining, expected) in [
            (vec!["a", "d", "y"], Some("d")),
            (vec!["y", "a"], Some("a")),
            (vec!["q", "z", "y"], Some("y")),
            (vec!["p", "q"], Some("q")),
            (vec![], None),
        ] {
            let selection = ArchiveSelection::capture(Some(&before), rows);
            let change = selection.after_sync(Some(&after), || local(vec![remaining]));
            let mut state = ServerState {
                selected: Some("b".into()),
                ..Default::default()
            };
            assert!(change.apply(&mut state));
            assert_eq!(state.selected.as_deref(), expected);
        }
    }

    #[test]
    fn following_an_external_archive_keeps_the_destination_tab_and_split_focus() {
        let mut layout = Layout::default();
        layout.reconcile(["main", "side", "guest"]);
        layout.group("guest", "side", Direction::Right);
        let mut state = ServerState {
            selected: Some("old".into()),
            layouts: [("next".into(), layout.clone())].into(),
            ..Default::default()
        };
        let selection = ArchiveSelection::capture(Some(&workspace("old", false)), || {
            local(vec![vec!["old", "next"]])
        });
        let change =
            selection.after_sync(Some(&workspace("old", true)), || local(vec![vec!["next"]]));
        assert!(change.apply(&mut state));
        let selected = state.selected.as_deref().unwrap();
        assert_eq!(selected, "next");
        assert_eq!(state.layouts[selected], layout);
        assert_eq!(state.layouts[selected].focus, "guest");
    }

    #[test]
    fn only_a_new_archive_of_the_same_selected_workspace_can_move_selection() {
        let active = workspace("a", false);
        let archived = workspace("a", true);
        let mut other_server = archived.clone();
        other_server.server_id = "peer".into();
        let other = workspace("b", true);
        let rows = || local(vec![vec!["a", "b"]]);
        for (previous, current) in [
            (None, Some(&archived)),
            (Some(&archived), Some(&archived)),
            (Some(&archived), Some(&active)),
            (Some(&active), Some(&active)),
            (Some(&active), Some(&other)),
            (Some(&active), Some(&other_server)),
            (Some(&active), None),
        ] {
            let selection = ArchiveSelection::capture(previous, rows);
            let change = selection.after_sync(current, rows);
            assert!(matches!(change, SelectionChange::Keep));
        }
    }

    #[test]
    fn archiving_unselected_pins_keeps_live_and_unknown_pins_without_moving_selection() {
        let mut state = ServerState {
            selected: Some("live".into()),
            pinned: ["a".into(), "b".into(), "live".into(), "absent".into()].into(),
            ..Default::default()
        };
        let rows = [
            workspace("a", true),
            workspace("live", false),
            workspace("b", true),
        ];
        assert!(remove_archived_pins(&mut state, &rows));
        assert_eq!(
            state.pinned,
            ["absent".to_owned(), "live".to_owned()].into()
        );
        assert_eq!(state.selected.as_deref(), Some("live"));
        assert!(!remove_archived_pins(&mut state, &rows));
    }
}
