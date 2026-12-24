mod access;
mod staging;
mod storage;
#[cfg(test)]
mod tests;

use crate::drafts::Drafts;
use anyhow::{Context, Result, ensure};
use desktop_core::download_name::is_portable_component;
use desktop_inspector::preview::{DeviceFile, Kind};
use gpui::{Image, RenderImage};
use serde::{Deserialize, Serialize};
pub(super) use staging::{PendingFiles, prepare};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use storage::Attachment;
use tokio::fs;
use uuid::Uuid;

#[derive(Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct StagedFile {
    pub id: Uuid,
    pub name: String,
}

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
        let _ = tokio::task::spawn_blocking(move || {
            for file in files {
                let id = file.id;
                if let Ok(attachment) = Attachment::open(&store.attachments, file)
                    && store.may_discard_attachment(id)
                {
                    let _ = attachment.remove();
                }
            }
        })
        .await;
    });
}

impl StagedFile {
    #[cfg(test)]
    pub async fn path(&self, directory: &Path) -> Result<PathBuf> {
        Ok(self.open(directory).await?.path())
    }

    pub(super) async fn open_for_upload(&self, directory: &Path) -> Result<fs::File> {
        Ok(fs::File::from_std(self.open(directory).await?.file))
    }

    async fn open(&self, directory: &Path) -> Result<Attachment> {
        validate_name(&self.name)?;
        let directory = directory.to_owned();
        let staged = self.clone();
        tokio::task::spawn_blocking(move || Attachment::open(&directory, staged))
            .await?
            .with_context(|| self.reattach_message())
    }

    pub(super) fn reattach_message(&self) -> String {
        format!("Reattach {} before sending.", self.label())
    }

    #[cfg(test)]
    pub fn discard(&self, directory: &Path) {
        if let Ok(attachment) = Attachment::open(directory, self.clone()) {
            let _ = attachment.remove();
        }
    }

    pub(super) fn label(&self) -> &str {
        if is_portable_component(&self.name) {
            &self.name
        } else {
            "Unavailable attachment"
        }
    }
}

fn validate_name(name: &str) -> Result<()> {
    ensure!(is_portable_component(name), "Invalid attachment name.");
    Ok(())
}

const MAX_BYTES: u64 = 500 * 1024 * 1024;
pub(super) enum Source {
    File(PathBuf),
    Image(Image),
    Annotation(String, Arc<Image>),
}

impl From<PathBuf> for Source {
    fn from(path: PathBuf) -> Self {
        Self::File(path)
    }
}

#[cfg(test)]
pub(super) async fn stage(
    directory: PathBuf,
    sources: Vec<impl Into<Source>>,
) -> Result<Vec<StagedFile>> {
    let pending = prepare(directory, sources.into_iter().map(Into::into).collect()).await?;
    let files = pending.files()?;
    pending.keep();
    Ok(files)
}

pub(super) enum Preview {
    Picture(Arc<RenderImage>),
    Ready,
    Unavailable,
}

impl StagedFile {
    pub(super) fn device(&self, directory: &Path) -> Option<DeviceFile> {
        let staged = self.clone();
        let directory = directory.to_owned();
        DeviceFile::staged(self.name.clone(), move || {
            Ok(Attachment::open(&directory, staged.clone())
                .with_context(|| staged.reattach_message())?
                .file)
        })
    }

    pub(super) async fn preview(&self, directory: &Path) -> Result<Preview> {
        self.open(directory).await?;
        if let Some(kind) = Kind::media(&self.name)
            && let Some(device) = self.device(directory)
            && device.supports_thumbnail(kind)
        {
            let edge = if kind.is_picture() { 192 } else { 480 };
            if let Ok(image) = device.thumbnail(kind, edge).await {
                return Ok(Preview::Picture(image));
            }
        }
        Ok(Preview::Ready)
    }
}
