#[derive(Clone, Debug, Eq, PartialEq)]
pub enum WorkspaceChange {
    Review,
    Diff(String),
    Edit(String),
}

impl WorkspaceChange {
    pub fn path(&self, root: &str) -> Option<String> {
        let (Self::Diff(path) | Self::Edit(path)) = self else {
            return None;
        };
        let windows = paths::windows(root);
        ((root.starts_with('/') || windows || root.starts_with("~/"))
            && paths::valid_git_path(path, windows))
        .then(|| paths::absolute(root, path))
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum InspectorEvent {
    ComparisonFilesChanged,
    Changes(WorkspaceChange),
    OpenFile(String),
    OpenDiff(String),
    OpenUrl(String),
    Insert(String),
    OpenSession(String),
    RenameWorkspace(String),
    ArchiveWorkspace(String),
    ShowInChat {
        session_id: String,
        tool_use_id: String,
    },
}

mod document;
mod drafts;
mod editor;
mod file_pane;
mod gallery;
mod git;
pub mod keyboard;
mod location;
mod recents;
mod review;
mod routes;
mod sidebar;
mod tree;

pub use desktop_media::{attachment_target, clipboard, preview, tool_icons, transfer};
use desktop_media::{paths, widgets};
pub use drafts::InspectorProfile;
pub use editor::{HtmlPreview, HtmlPreviewFactory, WorkspaceFile};
pub use file_pane::{FileDeleted, FilePane, ReviewChanged};
pub use keyboard::Document;
pub use recents::FileRecents;
pub use routes::FileRoute;
pub use sidebar::{
    AgentFamilies, AgentWorkspace, AgentWorkspaceMenu, BotTranscriptEvent, ChildAgentEvent,
    ChildAgents, DesktopAction, DesktopEvent, Inspector, InspectorClients, InspectorDisclosure,
    InspectorFiles, InspectorTab, InspectorTarget, LightboxOpen,
};
