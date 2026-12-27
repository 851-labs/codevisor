mod choose;
mod compose;
mod gallery;
mod pending;
mod picker;
mod poster;
mod recovery;
mod saved;
#[cfg(test)]
mod tests;
pub(crate) mod thumbnail;
mod transfer;

pub use choose::{PickedAttachments, PickedFile, pick_attachments};
pub use compose::is_photo;
use picker::{MissingFile, Reattach};
pub(crate) use recovery::FileRetry;
pub use saved::FileStore;
pub(crate) use saved::Upload;

use crate::{ChatPane, session::Attachment};
use gpui::{Context, Entity, Image, Task, prelude::*};
use poster::Poster;
use std::{path::PathBuf, sync::Arc};

impl From<desktop_transcript::Attachment> for Attachment {
    fn from(file: desktop_transcript::Attachment) -> Self {
        Self {
            file_id: file.file_id,
            name: file.name,
            mime_type: file.mime_type,
            size_bytes: file.size_bytes,
            kind: file.kind,
        }
    }
}

#[derive(Clone)]
enum Source {
    Path(PathBuf),
    Workspace(desktop_core::WorkspaceFile),
    Image(Arc<Image>, String),
    Staged(crate::staging::StagedFile),
}

pub(crate) enum Transfer {
    Staged,
    Uploading,
    Ready(Attachment),
    Failed(String),
}

#[derive(Default)]
enum Copies {
    #[default]
    Stored,
    QueueEdit(crate::staging::PreviewLeases),
}

impl Copies {
    fn release(&mut self) {
        if let Self::QueueEdit(leases) = self {
            leases.release();
        }
    }
}

pub(crate) struct Chip {
    name: String,
    source: Option<Source>,
    store: Option<FileStore>,
    copies: Copies,
    original: Option<Upload>,
    pub state: Transfer,
    thumbnail: Poster,
    task: Option<Task<()>>,
}

impl Chip {
    fn new(name: String, state: Transfer) -> Self {
        Self {
            name,
            state,
            source: None,
            store: None,
            copies: Copies::Stored,
            original: None,
            thumbnail: Poster::Empty,
            task: None,
        }
    }

    fn pending(source: Source) -> Self {
        let name = match &source {
            Source::Path(path) => path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            Source::Image(_, name) => name.clone(),
            Source::Workspace(file) => file.name().to_owned(),
            Source::Staged(file) => file.label().into(),
        };
        Self {
            source: Some(source),
            ..Self::new(name, Transfer::Uploading)
        }
    }

    pub(crate) fn uploaded(file: Attachment) -> Self {
        Self::new(file.name.clone(), Transfer::Ready(file))
    }

    pub(crate) fn interrupted(name: String) -> Self {
        let name = name
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or_default()
            .to_owned();
        let reason = format!("Choose “{name}” again to finish uploading.");
        Self::new(name, Transfer::Failed(reason))
    }

    pub(crate) fn display_name(&self) -> &str {
        self.name.rsplit(['/', '\\']).next().unwrap_or_default()
    }

    fn copying(&self) -> bool {
        self.store.is_some()
            && self.task.is_some()
            && matches!(self.state, Transfer::Uploading)
            && matches!(
                self.source,
                Some(Source::Path(_) | Source::Image(..) | Source::Workspace(_))
            )
    }

    pub(crate) fn needs_file(&self) -> bool {
        self.source.is_none() && matches!(self.state, Transfer::Failed(_))
    }

    pub(crate) fn replace_file(&mut self, path: PathBuf) {
        self.copies.release();
        *self = Self {
            store: self.store.take(),
            copies: std::mem::take(&mut self.copies),
            original: self.original.take(),
            ..Self::pending(Source::Path(path))
        };
    }

    pub(crate) fn attachment(&self) -> Option<&Attachment> {
        if let Transfer::Ready(a) = &self.state {
            Some(a)
        } else {
            None
        }
    }

    pub(crate) fn pending_attachment(&self, id: &str, index: usize) -> Attachment {
        if let Some(file) = self.attachment() {
            return file.clone();
        }
        let mime = mime_guess::from_path(&self.name).first_or_octet_stream();
        let kind = if self.visual() == Some(poster::Visual::Image) {
            "image"
        } else {
            "file"
        };
        Attachment {
            file_id: format!("pending-{id}-{index}"),
            name: self.name.clone(),
            mime_type: mime.to_string(),
            kind: kind.into(),
            size_bytes: 0,
        }
    }

    pub(crate) fn error(&self) -> Option<&str> {
        if let Transfer::Failed(err) = &self.state {
            Some(err)
        } else {
            None
        }
    }
}

impl ChatPane {
    pub fn copying_attachments(&self, cx: &gpui::App) -> bool {
        self.files.iter().any(|chip| chip.read(cx).copying())
    }

    pub(crate) fn observe_file(chip: &Entity<Chip>, cx: &mut Context<Self>) {
        cx.observe(chip, |this, _, cx| {
            this.attachments_changed(cx);
        })
        .detach();
    }

    pub(crate) fn uploaded(&self, file: Attachment, cx: &mut Context<Self>) -> Entity<Chip> {
        self.mount_attachment(Chip::uploaded(file), cx)
    }

    pub(crate) fn mount_attachment(&self, mut chip: Chip, cx: &mut Context<Self>) -> Entity<Chip> {
        let entity = cx.new(|cx| {
            if !self.api.client.is_runner() {
                chip.restore_preview(self.api.client.clone(), cx);
            }
            chip
        });
        Self::observe_file(&entity, cx);
        entity
    }
}
