mod command;
mod context;
#[cfg(any(target_os = "linux", target_os = "windows", test))]
mod support;
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
mod transport;
#[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows", test))]
mod wire;

pub use command::{
    Command, Destination, DestinationKind, Edge, LayoutAction, LayoutRequest, NavigationRequest,
    PageRequest, WindowRequest,
};
pub use context::{
    Capabilities, ClientContext, HostMachine, PageContext, PaneContext, SplitContext, TabContext,
    WindowContext, WorkspaceContext,
};

use desktop_core::Client;
use tokio::sync::{mpsc, oneshot};

pub struct Connection {
    pub client_id: String,
    pub requests: mpsc::Receiver<Request>,
}

#[derive(Debug)]
pub struct Request {
    pub command: Command,
    pub reply: oneshot::Sender<Result<ClientContext, String>>,
}

pub fn start(client: Client) -> Option<Connection> {
    WindowIdentity::new().start(client, None)
}

pub struct WindowIdentity {
    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    id: uuid::Uuid,
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    support: support::Cache,
}

impl WindowIdentity {
    pub fn new() -> Self {
        Self {
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
            id: uuid::Uuid::new_v4(),
            #[cfg(any(target_os = "linux", target_os = "windows"))]
            support: support::Cache::default(),
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux", target_os = "windows"))]
    pub fn start(&self, client: Client, runs_on: Option<HostMachine>) -> Option<Connection> {
        transport::start(self, client, runs_on)
    }

    #[cfg(not(any(target_os = "macos", target_os = "linux", target_os = "windows")))]
    pub fn start(&self, _client: Client, _runs_on: Option<HostMachine>) -> Option<Connection> {
        None
    }
}

impl Default for WindowIdentity {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests;
