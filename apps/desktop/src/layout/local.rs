use desktop_core::navigation::{Navigation, Pane};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

const LOCAL: &str = "desktop-local";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewTab {
    pub workspace: String,
    pub id: String,
}

impl NewTab {
    pub fn new(workspace: &str) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            workspace: workspace.into(),
        }
    }

    pub fn matches(pane: &Pane) -> bool {
        pane.provider_id == LOCAL && pane.pane_type == "new-tab"
    }

    fn pane(&self) -> Pane {
        Pane {
            id: self.id.clone(),
            workspace_id: self.workspace.clone(),
            title: "New tab".into(),
            provider_id: LOCAL.into(),
            pane_type: "new-tab".into(),
            resource_id: None,
            resource_kind: None,
            resource_server_id: None,
            metadata: None,
            checkout_id: None,
            position: None,
            live_title: None,
            created_at: String::new(),
            revision: 0,
        }
    }

    /// Local tabs have no server row until a choice is made. The server's first
    /// matching row replaces the placeholder even when the sync stream wins the race.
    pub fn project(tabs: &mut Vec<Self>, nav: &mut Navigation) {
        nav.panes.retain(|pane| !Self::matches(pane));
        if tabs.is_empty() {
            return;
        }
        let workspaces = nav
            .workspaces
            .iter()
            .map(|w| w.id.as_str())
            .collect::<HashSet<_>>();
        let mut known: HashSet<Uuid> = nav.panes.iter().filter_map(|p| p.id.parse().ok()).collect();
        tabs.retain(|tab| {
            workspaces.contains(tab.workspace.as_str())
                && tab.id.parse::<Uuid>().is_ok_and(|id| known.insert(id))
        });
        nav.panes.extend(tabs.iter().map(Self::pane));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn navigation() -> Navigation {
        serde_json::from_value(json!({
            "eventCursor":0, "sessions":[], "projects":[], "panes":[], "checkouts":[],
            "workspaces":[{"id":"ws", "serverId":"local", "projectId":"project",
                "handle":"one", "createdAt":"", "name":"One", "isArchived":false}]
        }))
        .unwrap()
    }

    #[test]
    fn new_tabs_survive_refresh_and_convert_to_server_panes_exactly_once() {
        let mut nav = navigation();
        let tab = NewTab::new("ws");
        let mut tabs = vec![tab.clone(), tab.clone(), NewTab::new("gone")];
        for _ in 0..2 {
            NewTab::project(&mut tabs, &mut nav);
            assert_eq!(tabs.len(), 1);
            assert_eq!(nav.panes.len(), 1);
            assert!(NewTab::matches(nav.pane(&tab.id).unwrap()));
        }
        let mut server = tab.pane();
        server.provider_id = "codevisor".into();
        server.pane_type = "terminal".into();
        nav.panes.push(server.clone());
        NewTab::project(&mut tabs, &mut nav);
        assert!(tabs.is_empty());
        assert_eq!(nav.panes, [server]);
    }

    #[test]
    fn removing_a_local_tab_does_not_leave_an_invisible_pane() {
        let mut nav = navigation();
        let mut tabs = vec![NewTab::new("ws")];
        NewTab::project(&mut tabs, &mut nav);
        tabs.clear();
        NewTab::project(&mut tabs, &mut nav);
        assert!(nav.panes.is_empty());
    }
}
