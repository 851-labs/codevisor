mod art;
mod avatar;
mod conversation;
mod editor;
mod home;
mod mascot;
mod models;
mod projects;
mod search;
use desktop_core::sections;
mod sheet;
mod sidebar;

pub use editor::BotEditorOptions;
pub use home::BotsHome;
pub use sidebar::{BotDestination, BotSidebar};

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum BotEvent {
    OpenSession(String),
    Home,
    Changed,
}
