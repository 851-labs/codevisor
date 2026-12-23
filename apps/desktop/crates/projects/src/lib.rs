//! Project discovery and setup for a single Codevisor server.
//!
//! Picking a run location records intent only. Call [`prepare`] on the
//! first send with a stable ID for that send, including across retries.

mod browser;
mod catalog;
mod git;
mod picker;
mod setup;
mod widgets;
mod worktree;

pub use picker::ProjectPicker;
pub use worktree::prepare;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Selection {
    pub id: String,
    pub name: String,
    pub new_worktree: bool,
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
