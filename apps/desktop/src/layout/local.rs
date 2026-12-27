use desktop_core::navigation::{Navigation, Pane, Workspace};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

const LOCAL: &str = "desktop-local";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalTab {
    pub workspace: String,
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subagent: Option<Subagent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    placeholder: Option<Placeholder>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Placeholder {
    project: String,
    created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Subagent {
    pub parent: String,
    pub server: Option<String>,
    pub tool_call_id: String,
    pub task_id: Option<String>,
    pub title: String,
}

impl Subagent {
    fn has_parent(&self, workspace: &str, nav: &Navigation) -> bool {
        !self.tool_call_id.trim().is_empty()
            && nav.panes_for(workspace).any(|pane| {
                pane.session_id() == Some(self.parent.as_str())
                    && pane.resource_server_id == self.server
            })
    }

    pub fn same_parent(&self, other: &Self) -> bool {
        self.parent == other.parent && self.server == other.server
    }

    pub fn same_task(&self, other: &Self) -> bool {
        self.same_parent(other)
            && (self.tool_call_id == other.tool_call_id
                || self
                    .task_id
                    .as_deref()
                    .is_some_and(|id| !id.is_empty() && other.task_id.as_deref() == Some(id)))
    }
}

impl LocalTab {
    pub fn new(workspace: &str) -> Self {
        Self::with_id(workspace, Uuid::new_v4().to_string())
    }

    pub(crate) fn with_id(workspace: &str, id: String) -> Self {
        Self {
            id,
            workspace: workspace.into(),
            subagent: None,
            placeholder: None,
        }
    }

    pub(crate) fn placeholder(ws: &Workspace) -> Self {
        Self {
            placeholder: Some(Placeholder {
                project: ws.project_id.clone(),
                created_at: ws.created_at.clone(),
            }),
            ..Self::new(&ws.id)
        }
    }

    pub(crate) fn is_placeholder(&self) -> bool {
        self.placeholder.is_some()
    }

    pub(crate) fn make_explicit(&mut self) {
        self.placeholder = None;
    }

    pub(crate) fn belongs_to(&self, ws: &Workspace) -> bool {
        self.workspace == ws.id
            && self.placeholder.as_ref().is_none_or(|owner| {
                owner.project == ws.project_id && owner.created_at == ws.created_at
            })
    }

    pub fn matches(pane: &Pane) -> bool {
        pane.provider_id == LOCAL && matches!(pane.pane_type.as_str(), "new-tab" | "subagent")
    }

    pub fn is_blank(pane: &Pane) -> bool {
        Self::matches(pane) && pane.pane_type == "new-tab"
    }

    pub fn is_subagent(pane: &Pane) -> bool {
        Self::matches(pane) && pane.pane_type == "subagent"
    }

    pub fn subagent_for(&self, pane: &Pane) -> Option<&Subagent> {
        let owner = self.subagent.as_ref()?;
        (self.id == pane.id
            && self.workspace == pane.workspace_id
            && Self::is_subagent(pane)
            && pane.resource_kind.as_deref() == Some("tool")
            && pane.resource_id.as_ref() == Some(&owner.tool_call_id)
            && pane.resource_server_id == owner.server)
            .then_some(owner)
    }

    pub(crate) fn pane(&self) -> Pane {
        let agent = self.subagent.as_ref();
        Pane {
            id: self.id.clone(),
            workspace_id: self.workspace.clone(),
            title: agent.map_or_else(|| "New tab".into(), |a| a.title.clone()),
            provider_id: LOCAL.into(),
            pane_type: if agent.is_some() {
                "subagent"
            } else {
                "new-tab"
            }
            .into(),
            resource_id: agent.map(|a| a.tool_call_id.clone()),
            resource_kind: agent.map(|_| "tool".into()),
            resource_server_id: agent.and_then(|a| a.server.clone()),
            metadata: None,
            checkout_id: None,
            position: None,
            live_title: None,
            terminal_activity: None,
            created_at: String::new(),
            revision: 0,
        }
    }

    pub fn project(tabs: &mut Vec<Self>, nav: &mut Navigation) {
        nav.panes.retain(|pane| !Self::matches(pane));
        if tabs.is_empty() {
            return;
        }
        let workspaces = nav
            .workspaces
            .iter()
            .filter(|w| !w.is_archived)
            .map(|w| w.id.as_str())
            .collect::<HashSet<_>>();
        let mut known: HashSet<Uuid> = nav.panes.iter().filter_map(|p| p.id.parse().ok()).collect();
        tabs.retain(|tab| {
            workspaces.contains(tab.workspace.as_str())
                && tab
                    .subagent
                    .as_ref()
                    .is_none_or(|agent| agent.has_parent(&tab.workspace, nav))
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
    fn subagent_artwork_and_view_share_the_same_local_pane_binding() {
        let mut tab = LocalTab::new("ws");
        tab.subagent = Some(Subagent {
            parent: "parent".into(),
            server: Some("peer".into()),
            tool_call_id: "tool".into(),
            task_id: None,
            title: "Helper".into(),
        });
        let mut pane = tab.pane();
        assert_eq!(tab.subagent_for(&pane).unwrap().parent, "parent");
        pane.resource_server_id = None;
        assert!(tab.subagent_for(&pane).is_none());
        pane = tab.pane();
        pane.resource_id = Some("replaced".into());
        assert!(tab.subagent_for(&pane).is_none());
        pane = tab.pane();
        pane.workspace_id = "other".into();
        assert!(tab.subagent_for(&pane).is_none());
    }

    #[test]
    fn local_tabs_survive_refresh_and_convert_to_server_panes_exactly_once() {
        let mut nav = navigation();
        let tab = LocalTab::new("ws");
        let mut tabs = vec![tab.clone(), tab.clone(), LocalTab::new("gone")];
        for _ in 0..2 {
            LocalTab::project(&mut tabs, &mut nav);
            assert_eq!(tabs.len(), 1);
            assert_eq!(nav.panes.len(), 1);
            assert!(LocalTab::matches(nav.pane(&tab.id).unwrap()));
        }
        let mut server = tab.pane();
        server.provider_id = "codevisor".into();
        server.pane_type = "terminal".into();
        nav.panes.push(server.clone());
        LocalTab::project(&mut tabs, &mut nav);
        assert!(tabs.is_empty());
        assert_eq!(nav.panes, [server]);
    }

    #[test]
    fn removing_a_local_tab_does_not_leave_an_invisible_pane() {
        let mut nav = navigation();
        let mut tabs = vec![LocalTab::new("ws")];
        LocalTab::project(&mut tabs, &mut nav);
        tabs.clear();
        LocalTab::project(&mut tabs, &mut nav);
        assert!(nav.panes.is_empty());
    }
}
