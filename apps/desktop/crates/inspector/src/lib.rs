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

mod document;
mod editor;
mod file_pane;
mod gallery;
mod git;
mod paths;
mod review;
mod sidebar;
mod transfer;
mod tree;
mod widgets;

pub use file_pane::FilePane;
pub use sidebar::{Inspector, InspectorTab};
