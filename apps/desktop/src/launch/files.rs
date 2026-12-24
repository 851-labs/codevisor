mod access;
mod staging;
mod storage;
#[cfg(test)]
mod tests;

use crate::drafts::Drafts;
use anyhow::{Context, Result, ensure};
use desktop_core::download_name::is_portable_component;
use gpui::{Image, ImageFormat};
use serde::{Deserialize, Serialize};
pub(super) use staging::{PendingFiles, prepare};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use storage::Attachment;
use tokio::fs;
use tokio::io::AsyncReadExt;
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
const MAX_PREVIEW_BYTES: u64 = 32 * 1024 * 1024;
const TEXT_BYTES: u64 = 32 * 1024;

pub(super) enum Source {
    File(PathBuf),
    Image(Image),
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
    Picture(Arc<Image>),
    Text(String),
    File(u64),
    Unavailable,
}

impl StagedFile {
    pub(super) async fn preview(&self, directory: &Path) -> Result<Preview> {
        let file = self.open_for_upload(directory).await?;
        let size = file.metadata().await?.len();
        let mut bytes = Vec::new();
        if let Some(format) = image_format(Path::new(&self.name)) {
            if size > MAX_PREVIEW_BYTES {
                return Ok(Preview::File(size));
            }
            file.take(MAX_PREVIEW_BYTES).read_to_end(&mut bytes).await?;
            return Ok(Preview::Picture(Arc::new(Image::from_bytes(format, bytes))));
        }
        file.take(TEXT_BYTES).read_to_end(&mut bytes).await?;
        if !bytes.contains(&0)
            && let Ok(mut text) = String::from_utf8(bytes)
        {
            if size > TEXT_BYTES {
                text.push_str("\n…");
            }
            return Ok(Preview::Text(text));
        }
        Ok(Preview::File(size))
    }
}

pub(super) fn image_format(path: &Path) -> Option<ImageFormat> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match extension.as_str() {
        "jpg" | "jpeg" => ImageFormat::Jpeg,
        "png" => ImageFormat::Png,
        "webp" => ImageFormat::Webp,
        "gif" => ImageFormat::Gif,
        "bmp" => ImageFormat::Bmp,
        "tif" | "tiff" => ImageFormat::Tiff,
        "ico" => ImageFormat::Ico,
        "pnm" | "ppm" | "pgm" | "pbm" => ImageFormat::Pnm,
        "svg" => ImageFormat::Svg,
        _ => return None,
    })
}
