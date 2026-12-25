use super::{Chip, Source, Transfer};
use crate::{ChatPane, session::Attachment};
use desktop_transcript::ComposerFile;
use gpui::{Context, EntityId, Window};

impl ChatPane {
    pub(super) fn open_composer_attachment(
        &mut self,
        id: EntityId,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(clicked) = self.files.iter().position(|file| file.entity_id() == id) else {
            return;
        };
        let chips = self.files.iter().map(|file| file.read(cx));
        let Some(gallery) = Gallery::new(chips, clicked) else {
            self.error = Some("This attachment is unavailable.".into());
            cx.notify();
            return;
        };
        self.focus_editor(window, cx);
        self.transcript.update(cx, |pane, cx| {
            pane.open_composer_attachments(gallery.files, gallery.selected, window, cx);
        });
    }
}

pub(super) struct Gallery {
    pub(super) files: Vec<ComposerFile>,
    pub(super) selected: usize,
}

impl Gallery {
    pub(super) fn new<'a>(chips: impl Iterator<Item = &'a Chip>, clicked: usize) -> Option<Self> {
        let mut files = Vec::new();
        let mut selected = None;
        for (index, chip) in chips.enumerate() {
            let Some(file) = chip.viewer_file() else {
                continue;
            };
            if index == clicked {
                selected = Some(files.len());
            }
            files.push(file);
        }
        Some(Self {
            files,
            selected: selected?,
        })
    }
}

impl Chip {
    pub(super) fn viewer_file(&self) -> Option<ComposerFile> {
        match &self.state {
            Transfer::Ready(file) => Some(ComposerFile::Uploaded(file.into())),
            Transfer::Staged if self.task.is_some() => None,
            Transfer::Uploading | Transfer::Staged => match self.source.as_ref()? {
                Source::Workspace(_) => None,
                Source::Staged(file) => self.store.as_ref()?.local(file),
                Source::Path(path) => Some(ComposerFile::Local {
                    name: self.name.clone(),
                    mime_type: mime_guess::from_path(path)
                        .first_or_octet_stream()
                        .to_string(),
                    path: path.clone(),
                }),
                Source::Image(image, name) => Some(ComposerFile::Image {
                    name: name.clone(),
                    image: image.clone(),
                }),
            },
            Transfer::Failed(_) => match self.source.as_ref()? {
                Source::Staged(file) => self.store.as_ref()?.local(file),
                _ => None,
            },
        }
    }
}

impl From<&Attachment> for desktop_transcript::Attachment {
    fn from(file: &Attachment) -> Self {
        Self {
            file_id: file.file_id.clone(),
            name: file.name.clone(),
            mime_type: file.mime_type.clone(),
            size_bytes: file.size_bytes,
            kind: file.kind.clone(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::attachments::poster::Visual;
    use gpui::{Image, ImageFormat};
    use std::{path::Path, sync::Arc};

    fn uploaded(id: &str, name: &str, mime: &str, kind: &str) -> Chip {
        Chip::uploaded(Attachment {
            file_id: id.into(),
            name: name.into(),
            mime_type: mime.into(),
            size_bytes: 4096,
            kind: kind.into(),
        })
    }

    fn picked(name: &str) -> Chip {
        let folder = if cfg!(windows) {
            r"C:\picked"
        } else {
            "/picked"
        };
        Chip::pending(Source::Path(Path::new(folder).join(name)))
    }

    #[test]
    fn mixed_gallery_keeps_the_clicked_copy_after_skipping_unavailable_chips() {
        let mut failed = picked("failed.txt");
        failed.state = Transfer::Failed("Unable to upload".into());
        let chips = [
            uploaded("same", "first.md", "text/markdown", "file"),
            failed,
            picked("notes.PDF"),
            picked("clip.mov"),
            uploaded("same", "last.md", "text/markdown", "file"),
        ];
        let gallery = Gallery::new(chips.iter(), 4).unwrap();
        assert_eq!(gallery.selected, 3);
        let [
            ComposerFile::Uploaded(first),
            ComposerFile::Local {
                name, mime_type, ..
            },
            ComposerFile::Local { path, .. },
            ComposerFile::Uploaded(last),
        ] = gallery.files.as_slice()
        else {
            panic!("Expected the two documents surrounding a local PDF and video");
        };
        assert_eq!(first.name, "first.md");
        assert_eq!(name, "notes.PDF");
        assert_eq!(mime_type, "application/pdf");
        assert!(path.ends_with("clip.mov"));
        assert_eq!(last.name, "last.md");
        for missing in [1, chips.len()] {
            assert!(Gallery::new(chips.iter(), missing).is_none());
        }
    }

    #[test]
    fn the_viewer_gets_the_pasted_original_and_a_server_id_for_a_path_like_remote_name() {
        let original = Arc::new(Image::from_bytes(ImageFormat::Png, vec![1, 2, 3]));
        let pasted = Chip::pending(Source::Image(original.clone(), "edited.png".into()));
        let remote = uploaded("shot", "/path/shot.png", "image/png", "image");
        let gallery = Gallery::new([&remote, &pasted].into_iter(), 1).unwrap();
        let [
            ComposerFile::Uploaded(file),
            ComposerFile::Image { name, image },
        ] = gallery.files.as_slice()
        else {
            panic!("Expected a server reference and the pasted image");
        };
        assert_eq!(file.file_id, "shot");
        assert_eq!(file.size_bytes, 4096);
        assert_eq!(file.mime_type, "image/png");
        assert_eq!(file.kind, "image");
        assert_eq!(name, "edited.png");
        assert!(Arc::ptr_eq(image, &original));
    }

    #[test]
    fn chip_layout_uses_native_names_and_uploaded_media_types_without_a_thumbnail() {
        assert_eq!(picked("notes.md").visual(), None);
        assert_eq!(picked("notes.PDF").visual(), Some(Visual::Pdf));
        assert_eq!(picked("clip.MOV").visual(), Some(Visual::Video));
        assert_eq!(picked("chart.png").visual(), Some(Visual::Image));
        assert_eq!(picked("part.OBJ").visual(), Some(Visual::Model));
        assert_eq!(picked("large.fbx").visual(), Some(Visual::Model));
        assert_eq!(
            uploaded("3d", "Scene", "model/gltf+json", "file").visual(),
            Some(Visual::Model)
        );
        for (mime, kind) in [
            ("APPLICATION/PDF; version=1.7", Visual::Pdf),
            ("Video/QuickTime", Visual::Video),
            ("image/svg+xml", Visual::Image),
        ] {
            assert_eq!(
                uploaded("id", "untitled", mime, "file").visual(),
                Some(kind)
            );
        }
    }
}
