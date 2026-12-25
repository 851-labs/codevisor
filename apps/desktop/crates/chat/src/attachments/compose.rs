use super::{Chip, MissingFile, Reattach, Source, picker::picker_result};
use crate::{
    ChatPane,
    submission::Busy,
    upload::{MAX_FILES, RUNNER_ATTACHMENTS_UNAVAILABLE},
};
use desktop_transcript::ComposerFile;
use gpui::{
    App, ClipboardEntry, ClipboardItem, Context, Entity, EntityId, Image, PathPromptOptions,
    Window, prelude::*,
};
use std::{path::PathBuf, sync::Arc};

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

impl ChatPane {
    pub(crate) fn browse(&mut self, photos: bool, window: &mut Window, cx: &mut Context<Self>) {
        if self.api.client.is_runner() || !self.can_compose(cx) {
            return;
        }
        let dialog = desktop_ui::prompt_for_paths(
            cx,
            PathPromptOptions {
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
            },
        );
        let task = cx.spawn_in(window, async move |weak, cx| {
            let result = picker_result(dialog.await);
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

    pub(super) fn retry_file(&mut self, id: EntityId, window: &mut Window, cx: &mut Context<Self>) {
        let Some(file) = self.failed_file(id, cx) else {
            return;
        };
        if file
            .read(cx)
            .task
            .as_ref()
            .is_some_and(|task| !task.is_ready())
        {
            return;
        }
        self.error = None;
        let Some(missing) = MissingFile::from_chip(&file, cx) else {
            file.update(cx, |chip, cx| chip.start(self.api.client.clone(), cx));
            return;
        };
        let bot = self.bot;
        let queue = self.draft.queue_id().map(str::to_owned);
        let picker = cx.spawn_in(window, async move |weak, cx| {
            let current = |pane: &mut Self, cx: &App| {
                pane.bot == bot
                    && pane.draft.queue_id() == queue.as_deref()
                    && pane.failed_file(id, cx).is_some_and(|file| {
                        MissingFile::from_chip(&file, cx).as_ref() == Some(&missing)
                    })
            };
            let result = Reattach::Compose
                .choose(std::slice::from_ref(&missing), &weak, cx, current)
                .await;
            let _ = weak.update_in(cx, |this, window, cx| {
                if !current(this, cx) {
                    return;
                }
                match result {
                    Ok(Some(mut paths)) => {
                        let Some(path) = paths.pop() else { return };
                        let Some(file) = this.failed_file(id, cx) else {
                            return;
                        };
                        file.update(cx, |chip, cx| chip.reattach(path, &this.api.client, cx));
                        this.focus_editor(window, cx);
                    }
                    Ok(None) => {}
                    Err(error) => this.error = Some(error.to_string()),
                }
                cx.notify();
            });
        });
        file.update(cx, |chip, _| chip.task = Some(picker));
        cx.notify();
    }

    fn failed_file(&self, id: EntityId, cx: &App) -> Option<Entity<Chip>> {
        if !self.can_compose(cx)
            || self.api.client.is_runner()
            || self.saving()
            || self.draft.revising()
        {
            return None;
        }
        let file = self.files.iter().find(|file| file.entity_id() == id)?;
        let chip = file.read(cx);
        chip.error()?;
        let same_store = match (&chip.store, &self.file_store) {
            (Some(old), Some(current)) => old.same_location(current),
            (None, None) => true,
            _ => false,
        };
        same_store.then(|| file.clone())
    }

    pub(crate) fn drop_workspace_file(
        &mut self,
        file: &desktop_core::WorkspaceFile,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        cx.stop_propagation();
        if !self.can_compose(cx) {
            return;
        }
        if let Err(error) = self
            .attachment_available(cx)
            .and_then(|_| file.attachable())
        {
            self.error = Some(error.to_string());
            cx.notify();
            return;
        }
        if file.path_on(&self.api.client).is_some() {
            self.add(Source::Workspace(file.clone()), window, cx);
            self.focus_editor(window, cx);
            return;
        }
        let question = window.prompt(
            gpui::PromptLevel::Warning,
            &format!("Attach “{}” to a chat on another machine?", file.name()),
            Some("This uploads a copy to the machine running this chat."),
            &[
                gpui::PromptButton::Cancel("Cancel".into()),
                gpui::PromptButton::Other("Attach".into()),
            ],
            cx,
        );
        let file = file.clone();
        let target = self.api.client.connection_id();
        let bot = self.bot;
        let queue = self.draft.queue_id().map(str::to_owned);
        let task = cx.spawn_in(window, async move |weak, cx| {
            if question.await.ok() != Some(1) {
                return;
            }
            let _ = weak.update_in(cx, |this, window, cx| {
                if this.api.client.connection_id() == target
                    && this.bot == bot
                    && this.draft.queue_id() == queue.as_deref()
                    && this.can_compose(cx)
                {
                    this.add(Source::Workspace(file), window, cx);
                    this.focus_editor(window, cx);
                }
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
            chip.store = self.file_store.clone();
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
        self.attachments_changed(cx);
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
}
