mod access;
mod pending;
mod storage;
#[cfg(test)]
mod tests;

use anyhow::{Context, Result, ensure};
use desktop_core::download_name::is_portable_component;
pub use desktop_media::preview::DeviceFile;
use desktop_media::preview::Kind;
use gpui::{Image, RenderImage};
pub(crate) use pending::PreviewLeases;
pub use pending::{PendingFiles, prepare};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use storage::Attachment;
use tokio::fs;
use uuid::Uuid;

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct StagedFile {
    pub id: Uuid,
    pub name: String,
}

impl StagedFile {
    pub async fn open_for_upload(&self, directory: &Path) -> Result<fs::File> {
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

    pub fn reattach_message(&self) -> String {
        format!("Reattach {} before sending.", self.label())
    }

    pub fn discard_if(self, directory: &Path, may_discard: impl FnOnce(Uuid) -> bool) {
        if let Ok(attachment) = Attachment::open(directory, self)
            && may_discard(attachment.staged.id)
        {
            let _ = attachment.remove();
        }
    }

    pub fn label(&self) -> &str {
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

use crate::upload::MAX_BYTES;
pub enum Source {
    File(PathBuf),
    Workspace(desktop_core::WorkspaceFile),
    Image(Image),
    NamedImage(String, Arc<Image>),
}

impl From<PathBuf> for Source {
    fn from(path: PathBuf) -> Self {
        Self::File(path)
    }
}

pub enum Preview {
    Picture(Arc<RenderImage>),
    Ready,
    Unavailable,
}

impl StagedFile {
    pub fn device(&self, directory: &Path) -> Option<DeviceFile> {
        self.checked_device(directory, || Ok(()))
    }

    pub fn checked_device(
        &self,
        directory: &Path,
        verify: impl Fn() -> anyhow::Result<()> + Send + Sync + 'static,
    ) -> Option<DeviceFile> {
        self.preview_device(directory, verify, |_| Ok(()))
    }

    fn preview_device(
        &self,
        directory: &Path,
        verify: impl Fn() -> Result<()> + Send + Sync + 'static,
        check_owner: impl Fn(&StagedFile) -> Result<()> + Send + Sync + 'static,
    ) -> Option<DeviceFile> {
        let staged = self.clone();
        let directory = directory.to_owned();
        DeviceFile::staged(self.name.clone(), move || {
            verify()?;
            let opened = Attachment::open(&directory, staged.clone())
                .with_context(|| staged.reattach_message())?;
            check_owner(&opened.staged)?;
            Ok(opened.file)
        })
    }

    pub async fn preview(&self, directory: &Path) -> Result<Preview> {
        self.open(directory).await?;
        if let Some(kind) = Kind::media(&self.name)
            && let Some(device) = self.device(directory)
            && device.supports_thumbnail(kind)
            && let Ok(image) = device.thumbnail(kind, 480).await
        {
            return Ok(Preview::Picture(image));
        }
        Ok(Preview::Ready)
    }
}
