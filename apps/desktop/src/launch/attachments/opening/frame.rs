use super::{Item, Launcher};
use crate::launch::files::Preview;
use anyhow::{Context as _, Result, ensure};
use gpui::{Context, Window};
use std::path::Path;

impl Launcher {
    pub(in crate::launch) fn frame_attachment(
        &mut self,
        path: &Path,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        ensure!(
            self.client.is_worktree_preview() && self.attachments.error.is_none(),
            "The local attachment is unavailable."
        );
        if self.attachments.staging() {
            return Ok(false);
        }
        ensure!(self.accepts_files(), "The composer cannot attach images.");
        if self.draft.files.is_empty() {
            self.add_files(vec![path.to_owned()], window, cx);
            return Ok(false);
        }
        let [file] = self.draft.files.as_slice() else {
            anyhow::bail!("Unexpected attachments in the frame draft.");
        };
        ensure!(
            self.draft.owns_attachments() && path.file_name() == Some(file.label().as_ref()),
            "The attachment changed during rendering."
        );
        match self.attachments.preview_for(&self.draft, file) {
            None => Ok(false),
            Some(Preview::Picture(_)) => Ok(true),
            _ => anyhow::bail!("The attachment could not be displayed as an image."),
        }
    }

    pub(in crate::launch) fn frame_lightbox(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<bool> {
        ensure!(self.client.is_worktree_preview(), "Expected a preview.");
        if let Some(view) = &self.attachments.preview {
            ensure!(
                self.attachments.opening_preview.is_some(),
                "The preview changed."
            );
            return view.read(cx).staged_image_ready(window, cx);
        }
        let Some(row) = self
            .attachments
            .frame_row
            .borrow()
            .as_ref()
            .and_then(gpui::WeakEntity::upgrade)
        else {
            return Ok(false);
        };
        let opening = self
            .opening_selection(cx)
            .context("The opening image is unavailable.")?;
        let [file] = opening.files.as_slice() else {
            anyhow::bail!("Expected one opening image.");
        };
        self.preview_opening(&opening, &Item::new(0, file), &row, window, cx);
        ensure!(
            self.attachments.preview.is_some(),
            "The image did not open."
        );
        Ok(false)
    }
}
