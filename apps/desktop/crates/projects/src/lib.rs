//! Project discovery and setup for a single Codevisor server.
//!
//! A run choice can update project defaults. Worktree creation waits until
//! the first send calls [`prepare`] with an ID that stays stable across retries.

mod browser;
mod catalog;
mod git;
mod menu;
mod paths;
mod picker;
mod preferences;
mod setup;
mod widgets;
mod worktree;

pub use picker::ProjectPicker;
pub use preferences::ProjectPreferences;
pub use worktree::{PreparedWorktree, prepare, prepare_worktree};

const LIVE_EVENTS: &str = "/v1/events/socket?since=9007199254740991&sync=1";

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Selection {
    pub id: String,
    pub name: String,
    pub new_worktree: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PickerTarget {
    Projects(Option<Selection>),
    RunLocation(Selection),
}

impl PickerTarget {
    fn selection(&self) -> Option<&Selection> {
        match self {
            Self::Projects(selection) => selection.as_ref(),
            Self::RunLocation(selection) => Some(selection),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ManageProjects {
    pub project_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectDirectory {
    pub path: String,
    pub is_git: bool,
}

impl ProjectDirectory {
    pub async fn load(
        client: &desktop_core::Client,
        machine: &str,
        selection: &Selection,
    ) -> anyhow::Result<Option<Self>> {
        let project = catalog::resolve(client, machine, &selection.id).await?;
        Ok(project.as_ref().map(Self::from))
    }
}

impl From<&catalog::Project> for ProjectDirectory {
    fn from(project: &catalog::Project) -> Self {
        Self {
            path: project.path().into(),
            is_git: project.is_git(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProjectEvent {
    /// Dismiss without replacing the current selection.
    Close,
    /// Commit the selection and dismiss. None means “No project”.
    Selected(Option<Selection>),
    /// Refresh project data without dismissing the picker.
    Changed,
}
