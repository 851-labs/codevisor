use super::{AddImage, AddMarkup, File, original::Original, selection::Selection};
use crate::{Attachment, TranscriptPane};
use anyhow::{Context as _, Result, ensure};
use gpui::{App, Context, Entity, Image, Window};
use std::{rc::Rc, sync::Arc};

const UNAVAILABLE: &str = "This chat can’t accept images right now.";

#[derive(Default)]
pub(super) struct ImageActions {
    saved: bool,
    original: bool,
}

enum Import<'a> {
    Saved(&'a Attachment),
    Original(Original),
}

impl ImageActions {
    pub fn available(pane: &TranscriptPane) -> Self {
        if !pane.interactive()
            || pane.subagent.is_some()
            || pane.client.is_runner()
            || pane.bot_thread.is_reader()
            || pane.has_open_bot_thread()
            || pane
                .media
                .viewer
                .as_ref()
                .is_some_and(|viewer| !viewer.has_message())
        {
            return Self::default();
        }
        Self {
            saved: pane.media.add_image.is_some(),
            original: pane.media.add_markup.is_some(),
        }
    }

    pub fn accepts(&self, file: &File) -> bool {
        self.import(file).is_some()
    }

    fn import<'a>(&self, file: &'a File) -> Option<Import<'a>> {
        if self.saved
            && let Some(image) = file.image_attachment()
        {
            return Some(Import::Saved(image));
        }
        if self.original {
            return Original::from_file(file).map(Import::Original);
        }
        None
    }
}

impl TranscriptPane {
    pub(super) fn add_chat_image(
        &mut self,
        selection: Rc<Selection>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.media.error = None;
        match ImageActions::available(self).import(&selection.file) {
            Some(Import::Saved(image)) => {
                let mut image = image.clone();
                image.kind = "image".into();
                Ready::Saved(image).add(selection, window, cx);
            }
            Some(Import::Original(original)) => {
                let work = original.load(self.client.clone());
                desktop_ui::run_in(
                    window,
                    cx,
                    work,
                    move |pane, result, window, cx| match result {
                        Ok(image) => Ready::Original(image).add(selection, window, cx),
                        Err(error) => pane.image_error(error, cx),
                    },
                )
                .detach();
            }
            None => self.image_error(UNAVAILABLE, cx),
        }
        cx.notify();
    }

    fn image_error(&mut self, error: impl std::fmt::Display, cx: &mut Context<Self>) {
        self.media.error = Some(format!("Unable to add image to chat. {error}"));
        cx.notify();
    }
}

enum Ready {
    Saved(Attachment),
    Original(Arc<Image>),
}

impl Ready {
    fn add(self, selection: Rc<Selection>, window: &mut Window, cx: &mut Context<TranscriptPane>) {
        let owner = cx.weak_entity();
        window.defer(cx, move |window, cx| {
            let Some(pane) = owner.upgrade() else { return };
            if let Err(error) = self.commit(&pane, &selection, window, cx) {
                pane.update(cx, |pane, cx| pane.image_error(error, cx));
            }
        });
    }

    fn commit(
        self,
        owner: &Entity<TranscriptPane>,
        selection: &Selection,
        window: &mut Window,
        cx: &mut App,
    ) -> Result<()> {
        let pane = owner.read(cx);
        ensure!(
            selection.current(pane, window),
            "The selected image changed. Try again."
        );
        let actions = ImageActions::available(pane);
        match self {
            Self::Saved(image) => {
                ensure!(actions.saved, "{UNAVAILABLE}");
                let add: Rc<AddImage> = pane.media.add_image.clone().context(UNAVAILABLE)?;
                owner.update(cx, |pane, cx| pane.dismiss_viewer(window, cx));
                add(image, window, cx);
                Ok(())
            }
            Self::Original(image) => {
                ensure!(actions.original, "{UNAVAILABLE}");
                let add: Rc<AddMarkup> = pane.media.add_markup.clone().context(UNAVAILABLE)?;
                owner.update(cx, |pane, cx| pane.dismiss_viewer(window, cx));
                add(selection.file.name.clone(), image, window, cx)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pictures::Source;

    #[test]
    fn saved_images_require_matching_metadata_and_cannot_fall_back_to_a_file_read() {
        let saved = ImageActions {
            saved: true,
            original: false,
        };
        let originals = ImageActions {
            saved: false,
            original: true,
        };
        let attachment = Attachment {
            file_id: "original + 1".into(),
            name: "diagram.png".into(),
            mime_type: "image/png".into(),
            kind: "file".into(),
            size_bytes: 429,
        };
        let mut file = File::attachment(&attachment);
        let Some(Import::Saved(image)) = saved.import(&file) else {
            panic!()
        };
        assert_eq!(image.file_id, attachment.file_id);
        assert_eq!(image.size_bytes, attachment.size_bytes);
        assert!(!originals.accepts(&file));
        file.source = Source::File("different".into());
        assert!(!saved.accepts(&file));
        let hinted = File::named(Source::File("unlisted".into()), "diagram.png".into());
        assert!(!saved.accepts(&hinted));
        assert!(!originals.accepts(&hinted));
        for (id, mime) in [
            ("id", "text/plain"),
            ("id", "application/octet-stream"),
            ("id", "image/../../other.png"),
            (" ", "image/png"),
            ("id\n", "image/png"),
        ] {
            let file = File::attachment(&Attachment {
                file_id: id.into(),
                mime_type: mime.into(),
                ..attachment.clone()
            });
            assert!(!saved.accepts(&file), "{id:?} {mime}");
            assert!(!originals.accepts(&file));
        }
        let generated = File::attachment(&Attachment {
            kind: "image".into(),
            mime_type: "application/octet-stream".into(),
            ..attachment
        });
        assert!(saved.accepts(&generated));
    }
}
