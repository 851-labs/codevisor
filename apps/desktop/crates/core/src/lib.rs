pub mod browser_use;
mod client;
pub mod download_name;
mod endpoint;
pub mod navigation;
pub mod preferences;
pub mod profile_path;
pub mod sections;
pub mod startup;
pub mod web_address;
mod workspace_file;
mod workspace_link;

pub use client::identity::Discovery;
pub use client::pause::UpdatePause;
pub use client::{Client, ConnectionId, ServerBuild, ServerError, Socket, checked};
pub use endpoint::segment;
pub use workspace_file::{WorkspaceFile, is_model_extension};
pub use workspace_link::WorkspaceLink;

use tokio::task::JoinHandle;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HarnessTerminal {
    Installation {
        key: String,
        terminal_id: String,
    },
    SignIn {
        key: Option<String>,
        terminal_id: String,
    },
}

pub fn spawn<F>(work: F) -> JoinHandle<F::Output>
where
    F: Future + Send + 'static,
    F::Output: Send + 'static,
{
    tokio::spawn(work)
}

struct CancelOnDrop<T>(JoinHandle<T>);

impl<T> Drop for CancelOnDrop<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub async fn background<T: Send + 'static>(
    work: impl Future<Output = anyhow::Result<T>> + Send + 'static,
) -> anyhow::Result<T> {
    let mut task = CancelOnDrop(spawn(work));
    (&mut task.0).await?
}
pub mod sync;
