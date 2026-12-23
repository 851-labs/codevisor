mod client;
mod endpoint;
pub mod navigation;
pub mod sections;

pub use client::{Client, ConnectionId, ServerError, Socket, checked};
pub use endpoint::segment;

use tokio::task::JoinHandle;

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

/// Run I/O on Tokio and tie its lifetime to the calling task.
pub async fn background<T: Send + 'static>(
    work: impl Future<Output = anyhow::Result<T>> + Send + 'static,
) -> anyhow::Result<T> {
    let mut task = CancelOnDrop(spawn(work));
    (&mut task.0).await?
}
pub mod sync;
