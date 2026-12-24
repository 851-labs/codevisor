use super::{File, valid_id};
use crate::{
    Attachment, TranscriptPane, attachment::Preview, attachment_group::Group, pictures::Source,
};
use desktop_core::Client;
use desktop_media::preview::{self, DeviceFile};
use gpui::{Context, Image, RenderImage, Window};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

const THUMBNAIL_EDGE: u32 = 192;

pub enum ComposerFile {
    Uploaded(Attachment),
    Local {
        name: String,
        mime_type: String,
        path: PathBuf,
    },
    Image {
        name: String,
        image: Arc<Image>,
    },
}

impl TranscriptPane {
    pub fn open_composer_attachments(
        &mut self,
        files: Vec<ComposerFile>,
        selected: usize,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.subagent.is_some() {
            return;
        }
        let Some(group) = Group::composer(files.into_iter().map(ComposerFile::resolve), selected)
        else {
            self.media.error = Some("This attachment is unavailable.".into());
            cx.notify();
            return;
        };
        if !self.open_file_action("", group.current(), window, cx) {
            self.show_group("", group, window, cx);
        }
    }
}

impl ComposerFile {
    pub fn accepts_path(path: &Path) -> bool {
        DeviceFile::accepts(path)
    }

    pub fn thumbnail(
        self,
        client: Client,
    ) -> Option<impl Future<Output = anyhow::Result<Arc<RenderImage>>> + Send> {
        let (source, kind) = self.thumbnail_source()?;
        Some(async move {
            match source {
                Source::Device(file) => file.thumbnail(kind, THUMBNAIL_EDGE).await,
                source => {
                    let url = preview::poster_url(&source.url()?);
                    preview::thumbnail(&client, &url, THUMBNAIL_EDGE).await
                }
            }
        })
    }

    fn thumbnail_source(self) -> Option<(Source, preview::Kind)> {
        if matches!(&self, Self::Uploaded(file) if file.kind != "image") {
            return None;
        }
        let file = self.resolve()?;
        let Preview::Media(kind) = file.preview else {
            return None;
        };
        kind.is_picture().then_some((file.source, kind))
    }

    fn resolve(self) -> Option<File> {
        match self {
            Self::Uploaded(file) => {
                let id = &file.file_id;
                (valid_id(id) && !matches!(id.trim(), "" | "." | ".."))
                    .then(|| File::attachment(&file))
            }
            Self::Local {
                name,
                mime_type,
                path,
            } => Some(File::device(DeviceFile::selected(path)?, &name, &mime_type)),
            Self::Image { name, image } => {
                let mime = image.format.mime_type();
                Some(File::device(DeviceFile::image(image), &name, mime))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_media::preview::Kind;

    fn uploaded(id: &str, name: &str, mime: &str) -> ComposerFile {
        ComposerFile::Uploaded(Attachment {
            file_id: id.into(),
            name: name.into(),
            mime_type: mime.into(),
            kind: "file".into(),
            size_bytes: 42,
        })
    }

    fn local(name: &str, mime: &str) -> ComposerFile {
        let folder = if cfg!(windows) {
            r"C:\picked"
        } else {
            "/picked"
        };
        ComposerFile::Local {
            path: Path::new(folder).join(name),
            name: name.into(),
            mime_type: mime.into(),
        }
    }

    #[tokio::test]
    async fn a_pending_document_reads_the_selection_and_uses_only_the_display_name_for_its_title() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("picked.md");
        std::fs::write(&path, "# Notes\nOriginal text").unwrap();
        let document = ComposerFile::Local {
            name: "../display.md".into(),
            mime_type: "text/markdown".into(),
            path,
        }
        .resolve()
        .unwrap();
        let client = Client::new("https://example.invalid", None).unwrap();
        assert_eq!(document.name, "display.md");
        assert_eq!(
            document.document(&client).await.unwrap(),
            "# Notes\nOriginal text"
        );
        assert!(document.target().is_none());
        assert!(document.source.url().is_err());
    }

    #[test]
    fn automatic_server_thumbnails_are_limited_to_uploaded_images_with_an_id() {
        let image = |id: &str| {
            let ComposerFile::Uploaded(mut file) = uploaded(id, "chart.png", "image/png") else {
                unreachable!()
            };
            file.kind = "image".into();
            ComposerFile::Uploaded(file)
        };
        let (source, _) = image("file + 1").thumbnail_source().unwrap();
        assert_eq!(
            preview::poster_url(&source.url().unwrap()),
            "/v1/files/file%20%2B%201?preview=1"
        );
        for id in [
            "",
            " ",
            ".",
            "..",
            "../other",
            "a\\b",
            "a\nb",
            "file:///test",
        ] {
            assert!(image(id).thumbnail_source().is_none(), "{id:?}");
        }
        for file in [
            uploaded("a", "clip.mov", "video/quicktime"),
            uploaded("b", "notes.pdf", "application/pdf"),
            uploaded("c", "chart.png", "image/png"),
            local("guide.md", "text/markdown"),
        ] {
            assert!(file.thumbnail_source().is_none());
        }
        let (local, _) = local("chart.png", "image/png").thumbnail_source().unwrap();
        assert!(local.url().is_err());
    }

    #[test]
    fn paging_keeps_the_clicked_duplicate_and_wraps_across_local_and_uploaded_originals() {
        let files = [
            uploaded("shared", "/folder/first.png", "image/png"),
            local("bundle.zip", "application/zip"),
            uploaded("../bad", "ignored.txt", "text/plain"),
            local("notes.md", "text/markdown"),
            uploaded("shared", "second.png", "image/png"),
            local("document.PDF", "application/pdf"),
            uploaded("movie", "clip", "video/quicktime"),
        ];
        let mut group = Group::composer(files.into_iter().map(ComposerFile::resolve), 4).unwrap();
        assert_eq!(group.position().as_deref(), Some("3 of 5"));
        assert_eq!(group.current().name, "second.png");
        assert!(group.step(1));
        let pdf = group.current();
        assert_eq!(pdf.preview, Preview::Media(Kind::Pdf));
        assert!(pdf.target().is_none());
        assert!(pdf.source.url().is_err());
        assert!(pdf.request(Kind::Pdf).unwrap().url.is_empty());
        assert!(group.step(1));
        assert_eq!(group.current().preview, Preview::Media(Kind::Video));
        assert_eq!(group.current().name, "clip.mov");
        assert!(group.step(1));
        let first = group.current();
        assert_eq!(first.name, "first.png");
        assert_eq!(first.request(Kind::Image).unwrap().url, "/v1/files/shared");
        assert!(group.step(1));
        assert!(matches!(group.current().source, Source::Device(_)));
        assert_eq!(group.current().preview, Preview::Text);
    }

    #[test]
    fn an_archive_can_offer_actions_but_a_missing_selection_never_opens_a_neighbor() {
        let group = |selected| {
            let files = [
                local("archive.zip", "application/zip"),
                uploaded("..", "bad.png", "image/png"),
                local("movie.mov", "video/quicktime"),
            ];
            Group::composer(files.into_iter().map(ComposerFile::resolve), selected)
        };
        let archive = group(0).unwrap();
        assert!(!archive.current().previewable());
        assert!(archive.current().target().is_none());
        assert!(group(1).is_none());
        let movie = group(2).unwrap();
        assert!(!movie.can_page());
        assert_eq!(movie.current().preview, Preview::Media(Kind::Video));
        assert!(group(3).is_none());
    }
}
