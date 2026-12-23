//! The Codevisor window control channel. Network and JSON work run on Tokio.
//! The window owns the receiver, makes all UI decisions and replies with live state.

mod command;
mod context;
#[cfg(target_os = "macos")]
mod transport;
#[cfg(any(target_os = "macos", test))]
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

/// Dropping `requests` cancels this connection, including any pending reconnect.
pub struct Connection {
    /// Send this ID as `clientId` on prompts from this window.
    pub client_id: String,
    pub requests: mpsc::Receiver<Request>,
}

/// Only one request is dispatched at a time. Check `reply.is_closed()` before
/// applying a deferred action, since the requesting socket may have gone away.
#[derive(Debug)]
pub struct Request {
    pub command: Command,
    /// Send the context after the action completes, or a user-facing refusal.
    pub reply: oneshot::Sender<Result<ClientContext, String>>,
}

/// Start a fresh window on a trusted Codevisor server. Returns `None` when
/// the platform or endpoint cannot participate in client control.
pub fn start(client: Client) -> Option<Connection> {
    WindowIdentity::new().start(client, None)
}

/// Share one identity across a window's machine connections. A new window
/// always gets a new ID because the broker replaces duplicate connections.
pub struct WindowIdentity {
    #[cfg(target_os = "macos")]
    id: uuid::Uuid,
}

impl WindowIdentity {
    pub fn new() -> Self {
        Self {
            #[cfg(target_os = "macos")]
            id: uuid::Uuid::new_v4(),
        }
    }

    /// Call once per trusted server. Supply `runs_on` only when the host
    /// machine running this window has its own verified Codevisor identity.
    #[cfg(target_os = "macos")]
    pub fn start(&self, client: Client, runs_on: Option<HostMachine>) -> Option<Connection> {
        transport::start(client, self.id, runs_on)
    }

    /// The server's ConnectedClient schema supports only macOS and iOS.
    #[cfg(not(target_os = "macos"))]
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
