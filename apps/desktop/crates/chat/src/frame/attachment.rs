use super::{ChatPane, FrameDraft};
use crate::{
    action::Delivery,
    attachments::{Chip, Transfer, Upload},
    outbox::{Message, Notice},
    staging::{self, PendingFiles, StagedFile},
};
use anyhow::{Context as _, Result, ensure};
use gpui::{App, Context, Entity, EntityId, Task};
use std::{
    cell::Cell,
    path::{Path, PathBuf},
    rc::Rc,
};
use tokio::io::AsyncReadExt as _;

pub(super) enum FrameImage<'a> {
    Selected(&'a Path),
    Copying {
        result: Rc<Cell<Option<Result<StagedImage>>>>,
        _task: Task<()>,
    },
    Mounted {
        chip: EntityId,
        upload: Upload,
        _files: PendingFiles,
    },
}

pub(super) struct StagedImage {
    files: PendingFiles,
    file: StagedFile,
}

impl FrameImage<'_> {
    pub(super) fn prepare(
        &mut self,
        chat: &mut ChatPane,
        directory: &Path,
        cx: &mut Context<ChatPane>,
    ) -> Result<bool> {
        ensure!(
            chat.can_drop_attachments(cx),
            "The bot composer cannot accept the frame attachment."
        );
        *self = match self {
            Self::Selected(path) => {
                ensure!(chat.file_store.is_some(), "Missing bot attachment store.");
                chat.attachment_available(cx)?;
                Self::start(path, directory, cx)
            }
            Self::Copying { result, .. } => {
                let Some(image) = result.take() else {
                    return Ok(false);
                };
                image?.mount(chat, cx)?
            }
            Self::Mounted { chip, upload, .. } => return chat.frame_image_ready(*chip, upload, cx),
        };
        Ok(false)
    }

    fn start(path: &Path, directory: &Path, cx: &mut Context<ChatPane>) -> Self {
        let result = Rc::new(Cell::new(None));
        let finished = result.clone();
        let work = StagedImage::copy(path.to_owned(), directory.to_owned());
        let task = desktop_ui::run(cx, work, move |_, image, _| finished.set(Some(image)));
        Self::Copying {
            result,
            _task: task,
        }
    }
}

impl StagedImage {
    async fn copy(path: PathBuf, directory: PathBuf) -> Result<Self> {
        let files = staging::prepare(directory.clone(), vec![path.into()]).await?;
        let [file]: [StagedFile; 1] = files
            .files()?
            .try_into()
            .map_err(|_| anyhow::anyhow!("Expected one frame attachment."))?;
        let mut staged = file.open_for_upload(&directory).await?;
        ensure!(
            (1..=FrameDraft::MAX_IMAGE_BYTES).contains(&staged.metadata().await?.len()),
            "The staged image exceeds the frame attachment limit."
        );
        let mut header = [0; 8];
        staged.read_exact(&mut header).await?;
        ensure!(
            header == *b"\x89PNG\r\n\x1a\n" || header.starts_with(b"\xff\xd8\xff"),
            "Expected a PNG or JPEG attachment."
        );
        Ok(Self { files, file })
    }

    fn mount(self, chat: &mut ChatPane, cx: &mut Context<ChatPane>) -> Result<FrameImage<'static>> {
        ensure!(chat.files.is_empty(), "The bot draft gained an attachment.");
        let store = chat
            .file_store
            .as_ref()
            .context("Missing bot attachment store.")?;
        let upload = store
            .staged(&self.file)
            .context("Invalid bot attachment.")?;
        let chip = chat.mount_attachment(upload.restore(Some(store), false), cx);
        let id = chip.entity_id();
        chat.files.push(chip);
        chat.attachments_changed(cx);
        Ok(FrameImage::Mounted {
            chip: id,
            upload,
            _files: self.files,
        })
    }
}

impl ChatPane {
    fn frame_image_ready(&self, id: EntityId, upload: &Upload, cx: &App) -> Result<bool> {
        let [chip] = self.files.as_slice() else {
            anyhow::bail!("The bot draft attachment changed.");
        };
        ensure!(
            chip.entity_id() == id
                && matches!(chip.read(cx).state, Transfer::Staged)
                && Upload::capture(chip.read(cx)) == *upload,
            "The bot draft attachment is unavailable or changed."
        );
        Ok(!self.attachment_scroll.bounds().is_empty() && thumbnail_ready(chip, cx))
    }
}

fn thumbnail_ready(chip: &Entity<Chip>, cx: &App) -> bool {
    let draft = Message {
        id: "",
        text: "",
        attachments: &[],
        chips: std::slice::from_ref(chip),
        posters: &[],
        file_count: 1,
        sender: None,
        attempted_at: None,
        submitted_at: None,
        delivery: Delivery::Bot {
            after_sequence: None,
        },
        notice: Notice::Waiting,
    };
    draft
        .pending_file(0, cx)
        .is_some_and(|file| file.image.is_some())
}

#[cfg(test)]
mod tests;
