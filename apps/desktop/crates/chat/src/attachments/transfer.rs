use super::{Chip, Source, Transfer, Upload, poster::Poster};
use crate::{
    session::Attachment,
    upload::{RUNNER_ATTACHMENTS_UNAVAILABLE, upload_file, upload_image},
};
use desktop_core::Client;
use desktop_ui::run;
use gpui::Context;
use std::{fmt, path::PathBuf};

#[derive(Debug)]
pub(super) struct Unavailable(pub(super) anyhow::Error);

impl fmt::Display for Unavailable {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(&self.0, f)
    }
}

impl std::error::Error for Unavailable {}

async fn upload_workspace(
    client: &Client,
    file: &desktop_core::WorkspaceFile,
) -> anyhow::Result<Attachment> {
    file.attachable()?;
    let temporary = tokio::task::spawn_blocking(tempfile::tempfile).await??;
    let mut buffer = tokio::fs::File::from_std(temporary);
    file.write_to(&mut buffer, crate::upload::MAX_BYTES).await?;
    tokio::io::AsyncSeekExt::rewind(&mut buffer).await?;
    client.verify_connection().await?;
    crate::upload::send_file(client, file.name(), buffer).await
}

impl Chip {
    pub(super) fn reattach(&mut self, path: PathBuf, client: &Client, cx: &mut Context<Self>) {
        if let Poster::Ready(_, image) = &self.thumbnail {
            cx.drop_image(image.clone(), None);
        }
        self.replace_file(path);
        self.start(client.clone(), cx);
    }

    pub(super) fn start(&mut self, client: Client, cx: &mut Context<Self>) {
        let Some(source) = self.source.clone() else {
            return;
        };
        if client.is_runner() {
            self.state = Transfer::Failed(RUNNER_ATTACHMENTS_UNAVAILABLE.into());
            cx.notify();
            return;
        }
        crate::outbox::track_upload(client.connection_id(), cx);
        let resuming_staged = matches!(self.state, Transfer::Staged | Transfer::Failed(_))
            && matches!(source, Source::Staged(_));
        self.state = Transfer::Uploading;
        if self.prepare_upload(&source, &client, cx) {
            cx.notify();
            return;
        }
        if !resuming_staged {
            self.load_thumbnail(client.clone(), cx);
        }
        let store = self.store.clone();
        let sender = client.clone();
        self.task = Some(run(
            cx,
            async move {
                match source {
                    Source::Staged(file) => {
                        let store =
                            store.ok_or_else(|| anyhow::anyhow!(file.reattach_message()))?;
                        store.send(&sender, &file).await
                    }
                    Source::Path(path) => match upload_file(&sender, &path).await {
                        Err(error) if error.is::<std::io::Error>() => {
                            Err(Unavailable(error).into())
                        }
                        result => result,
                    },
                    Source::Image(image, name) => upload_image(&sender, &name, &image).await,
                    Source::Workspace(file) => upload_workspace(&sender, &file).await,
                }
            },
            move |this, result, cx| {
                if this.finish_upload(result) {
                    this.load_thumbnail(client, cx);
                }
            },
        ));
        cx.notify();
    }

    pub(super) fn finish_upload(&mut self, result: anyhow::Result<Attachment>) -> bool {
        if !matches!(self.state, Transfer::Uploading) || self.task.take().is_none() {
            return false;
        }
        match result {
            Ok(file) => {
                self.source = None;
                self.original = None;
                if let super::Copies::QueueEdit(owned) = &mut self.copies {
                    *owned = None;
                }
                self.state = Transfer::Ready(file);
                true
            }
            Err(error) => {
                self.fail_upload(error);
                false
            }
        }
    }

    pub(super) fn fail_upload(&mut self, error: anyhow::Error) {
        let action = if error.is::<Unavailable>() {
            self.forget_source();
            "read"
        } else {
            "upload"
        };
        self.state = Transfer::Failed(format!(
            "Couldn’t {action} “{}”. {error}",
            self.display_name()
        ));
    }

    fn forget_source(&mut self) {
        if let super::Copies::QueueEdit(owned) = &mut self.copies {
            *owned = None;
        } else if matches!(self.source, Some(Source::Staged(_))) {
            self.original = Some(Upload::capture(self));
        }
        self.source = None;
        if matches!(self.thumbnail, Poster::Loading { .. }) {
            self.thumbnail = Poster::Empty;
        }
    }

    pub(crate) fn cancel(&mut self) {
        self.task = None;
        if self.source.is_some() {
            self.forget_source();
            self.state = Transfer::Failed("This upload was cancelled.".into());
        }
    }
}
