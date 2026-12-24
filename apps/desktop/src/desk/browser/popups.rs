use super::{Desk, Destination, Tab, Tabs, placement};
use crate::layout::Layout;
use desktop_browser::{BrowserLink, BrowserPopup};
use desktop_core::navigation::{Pane, Workspace};
use gpui::{App, Context, EntityId, Window};
use uuid::Uuid;

pub(in crate::desk) enum Opening {
    Link(BrowserLink),
    Popup(BrowserPopup),
}

impl Tabs {
    pub(in crate::desk) fn take_popup(&mut self, id: &str) -> Option<BrowserPopup> {
        self.pending.remove(id)
    }
}

impl Desk {
    fn popup_workspace(&self, child: &BrowserPopup, cx: &App) -> Option<&Workspace> {
        if !child.can_adopt(&self.client, &self.browser, cx) {
            return None;
        }
        let pane = self.nav.pane(child.opener_id())?;
        if pane.provider_id != "codevisor" || pane.pane_type != "browser" {
            return None;
        }
        let ws = self.nav.workspace(&pane.workspace_id)?;
        (!ws.is_archived && !self.nav.project(&ws.project_id)?.is_bot).then_some(ws)
    }

    pub(super) fn open_popup(
        &mut self,
        key: EntityId,
        child: BrowserPopup,
        destination: Destination,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let opener = child.opener_id();
        if !self.is_browser(opener, key) {
            return;
        }
        let Some(ws) = self.popup_workspace(&child, cx) else {
            return;
        };
        let workspace = ws.id.clone();
        let placement = placement(destination, opener, self.state.layouts.get(&workspace));
        let id = Uuid::new_v4().to_string();
        self.browser_tabs.pending.insert(id.clone(), child);
        self.upsert(workspace, id, Tab::browser(None), placement, w, cx);
    }

    pub(in crate::desk) fn accept_popup(
        &self,
        pane: &Pane,
        child: &BrowserPopup,
        cx: &App,
    ) -> bool {
        self.popup_workspace(child, cx)
            .is_some_and(|ws| ws.id == pane.workspace_id)
    }
}

impl Layout {
    pub(in crate::desk) fn place_child_after(&mut self, opener: &str, child: &str) {
        let Some(source) = self.tabs.iter().position(|tree| tree.contains(opener)) else {
            return;
        };
        let Some(index) = self.tabs.iter().position(|tree| tree.contains(child)) else {
            return;
        };
        if index == source {
            return;
        }
        self.remember_popup(child, opener);
        if index == source + 1 {
            return;
        }
        let mut ids: Vec<_> = self
            .tabs
            .iter()
            .map(|tree| self.tab_id(tree).to_owned())
            .collect();
        let moved = ids.remove(index);
        ids.insert(if index < source { source } else { source + 1 }, moved);
        let _ = self.reorder(ids);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::Direction;

    #[test]
    fn closing_a_focused_popup_returns_to_its_opener_in_a_split() {
        let mut layout = Layout::default();
        layout.reconcile(["left", "opener", "child", "tail"]);
        layout.group("opener", "left", Direction::Right);
        layout.place_child_after("opener", "child");
        layout.select("child");
        layout.reconcile(["left", "opener", "tail"]);
        assert_eq!(layout.focus, "opener");
    }

    #[test]
    fn closing_a_background_popup_keeps_the_selected_tab() {
        let mut layout = Layout::default();
        layout.reconcile(["opener", "child", "tail"]);
        layout.place_child_after("opener", "child");
        layout.select("tail");
        layout.reconcile(["opener", "tail"]);
        assert_eq!(layout.focus, "tail");
    }

    #[test]
    fn the_child_follows_the_whole_opener_split_without_stealing_focus() {
        let mut layout = Layout::default();
        layout.reconcile(["chat", "left", "opener", "tail", "child"]);
        layout.group("opener", "left", Direction::Right);
        layout.select("tail");
        layout.place_child_after("opener", "child");
        layout.reconcile(["chat", "left", "opener", "tail", "child"]);
        assert_eq!(layout.focus, "tail");
        assert!(layout.tabs[0].contains("chat"));
        assert!(layout.tabs[1].contains("opener") && layout.tabs[1].contains("left"));
        assert!(layout.tabs[2].contains("child"));
        assert!(layout.tabs[3].contains("tail"));
        let expected = layout.clone();
        layout.place_child_after("opener", "left");
        layout.place_child_after("closed", "child");
        assert_eq!(layout, expected);
    }
}
