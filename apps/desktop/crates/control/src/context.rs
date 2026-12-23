use serde::Serialize;

/// A snapshot scoped to the receiving machine, excluding archived workspaces.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientContext {
    pub is_active: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    pub workspaces: Vec<WorkspaceContext>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<PageContext>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub capabilities: Option<Capabilities>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub window: Option<WindowContext>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceContext {
    pub id: String,
    pub project_id: String,
    pub name: String,
    pub tab_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pane_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub tabs: Vec<TabContext>,
    /// Overrides the window's actions, e.g. a bot conversation can take only splits.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layout_actions: Option<Vec<String>>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TabContext {
    pub id: String,
    pub panes: Vec<PaneContext>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_leaf_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub splits: Option<Vec<SplitContext>>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneContext {
    pub id: String,
    pub kind: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub leaf_id: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitContext {
    pub branch_path: Vec<usize>,
    pub orientation: String,
    pub fractions: Vec<f64>,
    /// The ordered leaf IDs under each child of this branch.
    pub children: Vec<Vec<String>>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageContext {
    pub page: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settings_section: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub presentation: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub pages: Vec<String>,
    pub settings_sections: Vec<String>,
    pub layout_actions: Vec<String>,
    pub window_actions: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowContext {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub is_minimized: bool,
    pub is_fullscreen: bool,
    pub sidebar_visible: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostMachine {
    pub machine_id: String,
    pub name: String,
}
