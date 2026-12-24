mod gallery;
mod poster;
pub(crate) mod thumbnail;

use desktop_core::Client;
use desktop_transcript::ComposerFile;
use desktop_ui::run;
use gpui::{
    ClipboardEntry, ClipboardItem, Context, Entity, Image, PathPromptOptions, Task, Window,
    prelude::*,
};
use poster::Poster;
use std::{path::PathBuf, sync::Arc};

use crate::{
    ChatPane,
    session::Attachment,
    submission::Busy,
    upload::{MAX_FILES, RUNNER_ATTACHMENTS_UNAVAILABLE, upload_file, upload_image},
};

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
    Image(Arc<Image>, String),
}

pub fn is_photo(path: &std::path::Path) -> bool {
    mime_guess::from_path(path)
        .first_or_octet_stream()
        .essence_str()
        .starts_with("image/")
}

fn paste_attachments(
    item: &ClipboardItem,
    runner: bool,
    mut add: impl FnMut(Source),
) -> Result<bool, &'static str> {
    let mut consumed = false;
    for entry in item.entries() {
        match entry {
            ClipboardEntry::String(_) => continue,
            _ if runner => return Err(RUNNER_ATTACHMENTS_UNAVAILABLE),
            ClipboardEntry::Image(image) => {
                let name = format!("Pasted Image.{}", image.format.extension());
                add(Source::Image(Arc::new(image.clone()), name));
            }
            ClipboardEntry::ExternalPaths(paths) => {
                for path in paths.paths() {
                    add(Source::Path(path.clone()));
                }
            }
        }
        consumed = true;
    }
    Ok(consumed)
}

pub(crate) enum Transfer {
    Uploading,
    Ready(Attachment),
    Failed(String),
}

pub(crate) struct Chip {
    name: String,
    source: Option<Source>,
    pub state: Transfer,
    thumbnail: Poster,
    task: Option<Task<()>>,
}

impl Chip {
    fn pending(source: Source) -> Self {
        let name = match &source {
            Source::Path(path) => path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            Source::Image(_, name) => name.clone(),
        };
        Self {
            name,
            thumbnail: Poster::Empty,
            source: Some(source),
            state: Transfer::Uploading,
            task: None,
        }
    }

    pub(crate) fn uploaded(file: Attachment) -> Self {
        Self {
            name: file.name.clone(),
            state: Transfer::Ready(file),
            source: None,
            thumbnail: Poster::Empty,
            task: None,
        }
    }

    pub(crate) fn interrupted(name: String) -> Self {
        Self {
            name,
            source: None,
            state: Transfer::Failed("Choose this file again to finish uploading.".into()),
            thumbnail: Poster::Empty,
            task: None,
        }
    }

    pub(crate) fn display_name(&self) -> &str {
        self.name.rsplit(['/', '\\']).next().unwrap_or_default()
    }

    pub(crate) fn needs_file(&self) -> bool {
        self.source.is_none() && matches!(self.state, Transfer::Failed(_))
    }

    pub(crate) fn replace_file(&mut self, path: PathBuf) {
        *self = Self::pending(Source::Path(path));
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

    pub(crate) fn start(&mut self, client: Client, cx: &mut Context<Self>) {
        let Some(source) = self.source.clone() else {
            return;
        };
        if client.is_runner() {
            self.state = Transfer::Failed(RUNNER_ATTACHMENTS_UNAVAILABLE.into());
            cx.notify();
            return;
        }
        crate::outbox::track_upload(client.connection_id(), cx);
        self.state = Transfer::Uploading;
        self.load_thumbnail(client.clone(), cx);
        let sender = client.clone();
        self.task = Some(run(
            cx,
            async move {
                match source {
                    Source::Path(path) => upload_file(&sender, &path).await,
                    Source::Image(image, name) => upload_image(&sender, &name, &image).await,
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

    fn finish_upload(&mut self, result: anyhow::Result<Attachment>) -> bool {
        if self.task.take().is_none() {
            return false;
        }
        match result {
            Ok(file) => {
                self.source = None;
                self.state = Transfer::Ready(file);
                true
            }
            Err(error) => {
                self.state = Transfer::Failed(error.to_string());
                false
            }
        }
    }

    pub(crate) fn cancel(&mut self) {
        self.task = None;
        if matches!(self.thumbnail, Poster::Loading { .. }) {
            self.thumbnail = Poster::Empty;
        }
        if self.source.take().is_some() {
            self.state = Transfer::Failed("This upload was cancelled.".into());
        }
    }
}

impl ChatPane {
    pub(crate) fn observe_file(chip: &Entity<Chip>, cx: &mut Context<Self>) {
        cx.observe(chip, |this, _, cx| {
            this.attachments_changed(cx);
        })
        .detach();
    }

    pub(crate) fn uploaded(&self, file: Attachment, cx: &mut Context<Self>) -> Entity<Chip> {
        let entity = cx.new(|cx| {
            let mut chip = Chip::uploaded(file);
            if !self.api.client.is_runner() {
                chip.load_thumbnail(self.api.client.clone(), cx);
            }
            chip
        });
        Self::observe_file(&entity, cx);
        entity
    }

    pub(crate) fn browse(&mut self, photos: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.api.client.is_runner() || !self.can_compose(cx) {
            return;
        }
        let dialog = cx.prompt_for_paths(PathPromptOptions {
            files: true,
            directories: false,
            multiple: true,
            prompt: Some(
                if photos {
                    "Attach Photos"
                } else {
                    "Attach Files"
                }
                .into(),
            ),
        });
        let task = cx.spawn_in(window, async move |weak, cx| {
            let Ok(result) = dialog.await else {
                return;
            };
            let _ = weak.update_in(cx, |this, window, cx| {
                if !this.can_compose(cx) {
                    return;
                }
                match result {
                    Ok(Some(paths)) => {
                        for path in paths {
                            if photos && !is_photo(&path) {
                                this.error = Some(
                                    "Choose an image or use Files to attach other items.".into(),
                                );
                            } else {
                                this.add(Source::Path(path), window, cx);
                            }
                        }
                        this.focus_editor(window, cx);
                    }
                    Ok(None) => {}
                    Err(err) => this.error = Some(err.to_string()),
                }
                cx.notify();
            });
        });
        self.track_action(task, cx);
    }

    pub(crate) fn dropped(
        &mut self,
        paths: &[PathBuf],
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.can_compose(cx) {
            return;
        }
        for path in paths {
            self.add(Source::Path(path.clone()), window, cx);
        }
        self.focus_editor(window, cx);
    }

    pub(crate) fn paste(
        &mut self,
        item: &ClipboardItem,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        match paste_attachments(item, self.api.client.is_runner(), |source| {
            self.add(source, window, cx)
        }) {
            Ok(consumed) => consumed,
            Err(message) => {
                self.error = Some(message.into());
                cx.notify();
                true
            }
        }
    }

    fn attachment_available(&self, cx: &gpui::App) -> anyhow::Result<()> {
        anyhow::ensure!(self.can_compose(cx), "This chat is read-only.");
        anyhow::ensure!(!self.api.client.is_runner(), RUNNER_ATTACHMENTS_UNAVAILABLE);
        anyhow::ensure!(
            !self.saving(),
            "Finish saving the message before adding an attachment."
        );
        anyhow::ensure!(
            !self.draft.revising(),
            "Finish editing the goal before adding an attachment."
        );
        anyhow::ensure!(
            self.files.len() < MAX_FILES,
            "Attach up to {MAX_FILES} files per message."
        );
        Ok(())
    }

    pub(crate) fn attach_from_transcript(
        &mut self,
        image: desktop_transcript::Attachment,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Err(error) = self.attachment_available(cx) {
            self.error = Some(error.to_string());
            cx.notify();
            return;
        }
        let chip = self.uploaded(image.into(), cx);
        self.attachment_scroll.scroll_to_item(self.files.len());
        self.files.push(chip);
        self.attachments_changed(cx);
        self.focus_editor(window, cx);
    }

    pub(crate) fn attach_markup(
        &mut self,
        name: String,
        image: Arc<Image>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> anyhow::Result<()> {
        self.attachment_available(cx)?;
        self.upload_source(Source::Image(image, name), window, cx);
        self.focus_editor(window, cx);
        Ok(())
    }

    fn add(&mut self, source: Source, window: &mut Window, cx: &mut Context<Self>) {
        if let Err(error) = self.attachment_available(cx) {
            self.error = Some(error.to_string());
            cx.notify();
            return;
        }
        if let Source::Path(path) = &source
            && !ComposerFile::accepts_path(path)
        {
            self.error = Some("Choose a file on this device.".into());
            cx.notify();
            return;
        }
        self.upload_source(source, window, cx)
    }

    fn upload_source(&mut self, source: Source, window: &mut Window, cx: &mut Context<Self>) {
        let chip = cx.new(|cx| {
            let mut chip = Chip::pending(source);
            chip.start(self.api.client.clone(), cx);
            chip
        });
        cx.observe_in(&chip, window, |this, _, window, cx| {
            this.attachments_changed(cx);
            if this.busy == Some(Busy::Uploading) {
                this.save_queue_edit(window, cx);
            }
        })
        .detach();
        self.attachment_scroll.scroll_to_item(self.files.len());
        self.files.push(chip);
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_photo_pickers_accept_camera_images_without_accepting_other_files() {
        for name in [
            "camera.HEIC",
            "portrait.heif",
            "web.avif",
            "image.PNG",
            "crop.tiff",
        ] {
            assert!(is_photo(name.as_ref()), "{name}");
        }
        for name in ["document.pdf", "movie.mp4", "image.jpg.txt", "no-extension"] {
            assert!(!is_photo(name.as_ref()), "{name}");
        }
    }

    #[test]
    fn text_paste_falls_through_but_runner_attachments_never_start_uploads() {
        let mut clipboard = ClipboardItem::new_string("keep typing".into());
        let mut added = Vec::new();
        let mut paste = |item: &ClipboardItem, runner| {
            paste_attachments(item, runner, |source| added.push(source))
        };
        assert_eq!(paste(&clipboard, true), Ok(false));
        clipboard
            .entries
            .push(ClipboardEntry::Image(Image::empty()));
        assert!(paste(&clipboard, true).is_err());
        let path = PathBuf::from("example.txt");
        clipboard.entries.insert(
            0,
            ClipboardEntry::ExternalPaths(gpui::ExternalPaths(vec![path.clone()].into())),
        );
        assert!(paste(&clipboard, true).is_err());
        assert_eq!(paste(&clipboard, false), Ok(true));
        assert!(matches!(
            added.as_slice(),
            [Source::Path(file), Source::Image(..)] if file == &path
        ));
    }

    #[test]
    fn a_cancelled_upload_cannot_become_sendable_after_a_late_success() {
        let uploading = || {
            let mut chip = Chip::pending(Source::Path("selected.txt".into()));
            chip.task = Some(Task::ready(()));
            chip
        };
        let file = Attachment {
            file_id: "remote".into(),
            name: "selected.txt".into(),
            mime_type: "text/plain".into(),
            size_bytes: 12,
            kind: "file".into(),
        };
        let mut active = uploading();
        let mut cancelled = uploading();
        cancelled.cancel();
        assert!(active.finish_upload(Ok(file.clone())));
        assert_eq!(active.attachment(), Some(&file));
        assert!(!cancelled.finish_upload(Ok(file)));
        assert!(cancelled.attachment().is_none());
        assert!(cancelled.needs_file());
    }
}
