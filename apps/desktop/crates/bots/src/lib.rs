//! Codevisor bot discovery, conversation sidebar, and editor sheets.

mod art;
mod conversation;
mod editor;
mod home;
mod mascot;
mod models;
mod projects;
mod sections;
mod sheet;
mod sidebar;

pub use home::BotsHome;
pub use sidebar::BotSidebar;

/// Navigation and invalidation requests for the desktop shell.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BotEvent {
    /// Open the bot's *session* (not its bot or workspace identifier).
    OpenSession(String),
    /// Return to discovery after the selected conversation goes away.
    Home,
    /// A write succeeded. Refresh any other panes using the changed records.
    Changed,
}
