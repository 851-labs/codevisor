use super::{Desk, Pane, Placement, Tab};
use crate::layout::{Layout, Tree};
use gpui::{Context, Window};
use uuid::Uuid;

const HISTORY_LIMIT: usize = 32;

pub(in crate::desk) struct ClosedPane {
    pane: Pane,
    tab: String,
    index: usize,
    plugin_owner: Option<String>,
}

impl ClosedPane {
    pub(super) fn capture(desk: &Desk, pane: &Pane) -> Option<Self> {
        if pane.pane_type == "chat" && pane.session_id().is_none() {
            return None;
        }
        let layout = desk.state.layouts.get(&pane.workspace_id)?;
        let index = layout
            .tabs
            .iter()
            .position(|tree| tree.contains(&pane.id))?;
        Some(Self {
            pane: pane.clone(),
            tab: layout.tab_id(&layout.tabs[index]).to_owned(),
            index,
            plugin_owner: desk.state.plugin_owners.get(&pane.id).cloned(),
        })
    }

    fn tab(&self) -> Tab {
        let pane = &self.pane;
        let resource = if pane.pane_type == "terminal" && pane.provider_id == "codevisor" {
            Some(Uuid::new_v4().to_string())
        } else {
            pane.resource_id.clone()
        };
        Tab {
            kind: pane.pane_type.clone(),
            title: pane.title.clone(),
            resource,
            resource_server_id: pane.resource_server_id.clone(),
            checkout_id: pane.checkout_id.clone(),
            metadata: pane.metadata.clone(),
            provider: pane.provider_id.clone(),
            resource_kind: pane.resource_kind.clone(),
            link: None,
        }
    }

    pub(super) fn restore(self, desk: &mut Desk, pane: &Pane) {
        if let Some(layout) = desk.state.layouts.get_mut(&pane.workspace_id) {
            self.place(layout, &pane.id);
        }
        if pane.provider_id == "plugin-app"
            && let Some(owner) = self.plugin_owner
        {
            desk.state.plugin_owners.insert(pane.id.clone(), owner);
        }
    }

    fn place(&self, layout: &mut Layout, id: &str) {
        let Some(index) = layout
            .tabs
            .iter()
            .position(|tree| matches!(tree, Tree::Leaf(key) if key == id))
        else {
            return;
        };
        let mut order: Vec<_> = layout
            .tabs
            .iter()
            .map(|tab| layout.tab_id(tab).to_owned())
            .collect();
        let restored = order.remove(index);
        let destination = order
            .iter()
            .position(|tab| tab == &self.tab)
            .map_or_else(|| self.index.min(order.len()), |i| i + 1);
        order.insert(destination, restored);
        let _ = layout.reorder(order);
    }
}

impl Desk {
    pub(super) fn remember_closed(&mut self, pane: ClosedPane) {
        if self.closed.len() >= HISTORY_LIMIT {
            self.closed.remove(0);
        }
        self.closed.push(pane);
    }

    pub(in crate::desk) fn closed_index(&self) -> Option<usize> {
        let workspace = self.workspace().filter(|ws| !ws.is_archived)?;
        self.closed
            .iter()
            .rposition(|saved| saved.pane.workspace_id == workspace.id)
    }

    pub(in crate::desk) fn reopen(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        while let Some(index) = self.closed_index() {
            let closed = self.closed.remove(index);
            let pane = &closed.pane;
            if let Some(session) = pane.session_id() {
                if let Some(open) = self.nav.panes.iter().find(|open| {
                    open.session_id()
                        .is_some_and(|id| id.eq_ignore_ascii_case(session))
                        && open.resource_server_id == pane.resource_server_id
                }) {
                    self.select_pane(&open.id.clone(), window, cx);
                    return;
                }
                if self.chat_owner(pane, cx).is_none() {
                    continue;
                }
            }
            self.upsert(
                pane.workspace_id.clone(),
                Uuid::new_v4().to_string(),
                closed.tab(),
                Placement::Reopen(Box::new(closed)),
                window,
                cx,
            );
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::Direction;
    use serde_json::json;

    fn record(tab: &str, index: usize) -> ClosedPane {
        let pane = serde_json::from_value(json!({
            "id":"gone","workspaceId":"w","title":"Terminal","providerId":"codevisor",
            "paneType":"terminal","revision":1,"createdAt":"","resourceKind":"terminal",
            "resourceId":"old-pty","resourceServerId":"host","checkoutId":"checkout"
        }))
        .unwrap();
        ClosedPane {
            pane,
            tab: tab.into(),
            index,
            plugin_owner: None,
        }
    }

    #[test]
    fn reopened_panes_follow_a_moved_split_and_survive_server_refresh() {
        let mut layout = Layout::default();
        layout.reconcile(["first", "original", "gone", "last"]);
        layout.group("gone", "original", Direction::Right);
        layout.reconcile(["first", "original", "last"]);
        layout
            .reorder(vec!["original".into(), "first".into(), "last".into()])
            .unwrap();
        layout.reconcile(["first", "original", "last", "new"]);
        record("original", 1).place(&mut layout, "new");
        layout.reconcile(["first", "original", "last", "new"]);
        assert_eq!(
            layout.tabs.iter().map(Tree::first).collect::<Vec<_>>(),
            ["original", "new", "first", "last"]
        );
    }

    #[test]
    fn a_removed_tab_returns_at_its_previous_index_clamped_to_the_current_length() {
        let mut layout = Layout::default();
        layout.reconcile(["first", "last", "new"]);
        record("gone", 1).place(&mut layout, "new");
        assert_eq!(layout.tabs[1].first(), "new");
        record("gone", 8).place(&mut layout, "new");
        assert_eq!(layout.tabs[2].first(), "new");
    }

    #[test]
    fn terminals_reopen_in_the_same_checkout_without_reusing_the_closing_pty() {
        let payload = record("gone", 1).tab().body();
        assert_eq!(payload["checkoutId"], "checkout");
        assert_eq!(payload["resourceServerId"], "host");
        assert_ne!(payload["resourceId"], "old-pty");
        assert!(Uuid::parse_str(payload["resourceId"].as_str().unwrap()).is_ok());
    }
}
