#[cfg(test)]
mod tests;

use crate::drafts::Drafts;
pub(super) use desktop_chat::staging::{PendingFiles, Preview, Source, StagedFile, prepare};

pub(crate) fn discard_staged(store: &Drafts, files: Vec<StagedFile>) {
    if files.is_empty() {
        return;
    }
    let saved = store.checkpoint();
    let store = store.clone();
    desktop_core::spawn(async move {
        if saved.await.is_err() {
            return;
        }
        futures_util::future::join_all(files.into_iter().map(|file| store.discard_file(file)))
            .await;
    });
}

#[cfg(test)]
pub(super) async fn stage(
    directory: std::path::PathBuf,
    sources: Vec<impl Into<Source>>,
) -> anyhow::Result<Vec<StagedFile>> {
    let pending = prepare(directory, sources.into_iter().map(Into::into).collect()).await?;
    let files = pending.files()?;
    pending.keep();
    Ok(files)
}
