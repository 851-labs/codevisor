use super::{Desk, ServerState};
use desktop_core::navigation::Workspace;
use gpui::{Context, Window};
use std::collections::HashSet;

pub(super) enum ArchiveSelection {
    Inactive,
    Active {
        workspace: String,
        server: String,
        neighbors: Vec<String>,
    },
}

enum SelectionChange {
    Keep,
    Replace(Option<String>),
}

impl Desk {
    pub(super) fn archive_selection(&self) -> ArchiveSelection {
        ArchiveSelection::capture(self.workspace(), || self.active_workspace_sections())
    }

    pub(super) fn will_archive(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        match self.archive_selection().requested(id) {
            SelectionChange::Keep => {}
            SelectionChange::Replace(Some(next)) => self.pick_workspace(&next, window, cx),
            SelectionChange::Replace(None) => self.navigate(None, window, cx),
        }
    }

    pub(super) fn reconcile_archive(
        &mut self,
        selection: ArchiveSelection,
        cx: &mut Context<Self>,
    ) -> bool {
        let change = selection.after_sync(self.workspace(), || self.active_workspace_sections());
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
        sections: impl FnOnce() -> Vec<Vec<&'a str>>,
    ) -> Self {
        let Some(ws) = selected.filter(|ws| !ws.is_archived) else {
            return Self::Inactive;
        };
        let sections = sections();
        let Some((index, row)) = sections
            .iter()
            .enumerate()
            .find_map(|(i, group)| group.iter().position(|id| *id == ws.id).map(|row| (i, row)))
        else {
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
            .filter(|id| **id != ws.id)
            .map(|id| (*id).to_owned())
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
        sections: impl FnOnce() -> Vec<Vec<&'a str>>,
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
            .find(|id| active.contains(id.as_str()));
        SelectionChange::Replace(next)
    }
}

impl SelectionChange {
    fn apply(self, state: &mut ServerState) -> bool {
        let Self::Replace(next) = self else {
            return false;
        };
        state.selected = next;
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

    fn workspace(id: &str, archived: bool) -> Workspace {
        serde_json::from_value(json!({
            "id": id, "name": id, "handle": id, "projectId": "p",
            "serverId": "host", "isArchived": archived, "createdAt": ""
        }))
        .unwrap()
    }

    #[test]
    fn menu_archive_chooses_the_next_row_then_the_previous_row_before_leaving_a_section() {
        let rows = || vec![vec!["p", "q"], vec!["a", "b", "c"], vec!["z"]];
        for (selected, expected) in [("b", "c"), ("c", "b"), ("z", "c")] {
            let ws = workspace(selected, false);
            let change = ArchiveSelection::capture(Some(&ws), rows).requested(selected);
            assert!(matches!(change, SelectionChange::Replace(Some(id)) if id == expected));
        }

        let ws = workspace("a", false);
        let capture = || ArchiveSelection::capture(Some(&ws), rows);
        assert!(matches!(capture().requested("b"), SelectionChange::Keep));
        let last = ArchiveSelection::capture(Some(&ws), || vec![vec!["a"]]);
        assert!(matches!(
            last.requested("a"),
            SelectionChange::Replace(None)
        ));
    }

    #[test]
    fn a_batch_archive_skips_departed_neighbors_in_the_original_sidebar_order() {
        let before = workspace("b", false);
        let after = workspace("b", true);
        let rows = || vec![vec!["p", "q"], vec!["a", "b", "c", "d"], vec!["y", "z"]];
        for (remaining, expected) in [
            (vec!["a", "d", "y"], Some("d")),
            (vec!["y", "a"], Some("a")),
            (vec!["q", "z", "y"], Some("y")),
            (vec!["p", "q"], Some("q")),
            (vec![], None),
        ] {
            let selection = ArchiveSelection::capture(Some(&before), rows);
            let change = selection.after_sync(Some(&after), || vec![remaining]);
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
        let selection =
            ArchiveSelection::capture(Some(&workspace("old", false)), || vec![vec!["old", "next"]]);
        let change = selection.after_sync(Some(&workspace("old", true)), || vec![vec!["next"]]);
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
        let rows = || vec![vec!["a", "b"]];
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
