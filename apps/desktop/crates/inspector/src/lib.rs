//! Workspace details, file exploration and review for the desktop shell.

/// Navigation and composer actions handled by the host workspace.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum InspectorEvent {
    OpenFile(String),
    OpenDiff(String),
    OpenUrl(String),
    Insert(String),
    OpenSession(String),
}

mod clipboard;
mod document;
mod drafts;
mod editor;
mod file_pane;
mod gallery;
mod git;
mod keyboard;
mod location;
mod paths;
mod preview;
mod review;
mod routes;
mod sidebar;
mod transfer;
mod tree;
mod widgets;

pub use drafts::InspectorProfile;
pub use file_pane::FilePane;
pub use routes::FileRoute;
pub use sidebar::{Inspector, InspectorTab};
