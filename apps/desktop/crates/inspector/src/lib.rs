#[derive(Clone, Debug, Eq, PartialEq)]
pub enum InspectorEvent {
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

pub use desktop_media::{attachment_target, clipboard, preview, transfer};
use desktop_media::{paths, widgets};
pub use drafts::InspectorProfile;
pub use editor::{HtmlPreview, HtmlPreviewFactory, WorkspaceFile};
pub use file_pane::{FileDeleted, FilePane};
pub use keyboard::Document;
pub use recents::FileRecents;
pub use routes::FileRoute;
pub use sidebar::{
    BotTranscriptEvent, ChildAgentEvent, ChildAgents, DesktopAction, DesktopEvent, Inspector,
    InspectorClients, InspectorDisclosure, InspectorTab, LightboxOpen,
};
