mod browser;
mod catalog;
pub mod defaults;
mod folder;
mod git;
mod menu;
mod paths;
mod picker;
mod preferences;
mod routes;
mod session_import;
mod setup;
mod widgets;
mod worktree;

pub use catalog::Remote as RepositoryRemote;
pub use folder::FolderSource;
pub use git::{
    RepositoryAccess, RepositoryCheckout, RepositoryEvent, RepositorySetup, RepositorySheet,
    SandboxGit, SandboxSignIn, SandboxSignInEvent,
};
pub use picker::ProjectPicker;
pub use preferences::ProjectPreferences;
pub use routes::RepositoryHost;
pub use session_import::offer_session_import;
pub use widgets::project_symbol;
pub use worktree::{
    PreparedWorktree, WorktreeAttempt, WorktreeLog, WorktreeSetupFailure, prepare,
    prepare_worktree, prepare_worktree_with_log,
};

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

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct MissingCheckout {
    pub machine_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<Box<FolderSource>>,
    pub repo_key: String,
    pub name: String,
    pub new_worktree: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AddProjectTarget {
    pub machine_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectDirectory {
    pub path: String,
    pub is_git: bool,
}

impl ProjectDirectory {
    fn lookup_error(error: anyhow::Error) -> anyhow::Error {
        let denied = error
            .downcast_ref::<desktop_core::ServerError>()
            .is_some_and(|e| matches!(e.status.as_u16(), 401 | 403));
        error.context(if denied {
            "Couldn’t access the project folder. Check your access to this machine."
        } else {
            "Couldn’t verify the project folder. Try again or choose another project."
        })
    }
    pub async fn load(
        client: &desktop_core::Client,
        machine: &str,
        selection: &Selection,
    ) -> anyhow::Result<Option<Self>> {
        let project = catalog::resolve(client, machine, &selection.id)
            .await
            .map_err(Self::lookup_error)?;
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
    Close,
    Selected(Option<Selection>),
    Changed,
}
