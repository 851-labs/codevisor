use super::{File, valid_id};
use crate::{
    Attachment, TranscriptPane, attachment::Preview, attachment_group::Group, pictures::Source,
    previews::Thumbnail,
};
use desktop_core::Client;
use desktop_media::preview::{self, DeviceFile, Kind};
use gpui::{Context, Image, RenderImage, Window};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

const THUMBNAIL_EDGE: u32 = 192;
const POSTER_EDGE: u32 = 480;

pub enum ComposerFile {
    Uploaded(Attachment),
    Staged(DeviceFile),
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
        if client.is_runner() {
            return None;
        }
        let (source, kind) = self.thumbnail_source()?;
        Some(async move {
            match source {
                Thumbnail::Model(poster) => poster.load(&client).await,
                Thumbnail::Media(Source::Device(file), _) => {
                    let edge = if kind.is_picture() {
                        THUMBNAIL_EDGE
                    } else {
                        POSTER_EDGE
                    };
                    file.thumbnail(kind, edge).await
                }
                Thumbnail::Media(source @ Source::File(_), _)
                    if matches!(kind, Kind::Video | Kind::Pdf) =>
                {
                    preview::png_poster(&client, &source.url()?, POSTER_EDGE).await
                }
                Thumbnail::Media(source, _) => {
                    let url = preview::poster_url(&source.url()?);
                    preview::thumbnail(&client, &url, THUMBNAIL_EDGE).await
                }
            }
        })
    }

    fn thumbnail_source(self) -> Option<(Thumbnail, Kind)> {
        let automatic = match &self {
            Self::Uploaded(file) => automatic_poster(file),
            Self::Local { mime_type, .. } => !audio_or_playlist(&mime_essence(mime_type)),
            _ => true,
        };
        let file = self.resolve()?;
        let Preview::Media(kind) = file.preview else {
            return None;
        };
        if let Some(poster) = file.model_poster() {
            return Some((Thumbnail::Model(poster), kind));
        }
        let supported = automatic
            && match &file.source {
                Source::Device(device) => device.supports_thumbnail(kind),
                Source::File(_) => kind.is_picture() || matches!(kind, Kind::Video | Kind::Pdf),
                _ => false,
            };
        supported.then_some((Thumbnail::Media(file.source, file.name), kind))
    }

    fn resolve(self) -> Option<File> {
        match self {
            Self::Staged(device) => {
                let name = device.staged_name()?.to_owned();
                Some(File::device(device, &name, ""))
            }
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

fn mime_essence(mime: &str) -> String {
    mime.split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
}

fn audio_or_playlist(mime: &str) -> bool {
    mime.starts_with("audio/") || mime.contains("mpegurl") || mime.ends_with("/dash+xml")
}

fn automatic_poster(file: &Attachment) -> bool {
    let mime = mime_essence(&file.mime_type);
    if audio_or_playlist(&mime) {
        return false;
    }
    if file.kind == "image" {
        return true;
    }
    if file.kind != "file" || Kind::media(&file.name) == Some(Kind::Audio) {
        return false;
    }
    let extension = desktop_media::paths::extension(&file.name);
    if matches!(
        extension.as_str(),
        "m3u" | "m3u8" | "pls" | "mpd" | "asx" | "xspf"
    ) {
        return false;
    }
    matches!(
        mime.as_str(),
        "application/pdf"
            | "video/mp4"
            | "video/quicktime"
            | "video/webm"
            | "video/x-m4v"
            | "video/x-matroska"
            | "video/x-msvideo"
            | "video/mpeg"
            | "video/3gpp"
            | "video/ogg"
    )
}

#[cfg(test)]
mod model_tests;

#[cfg(test)]
mod tests {
    use super::*;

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
    fn automatic_server_thumbnails_require_an_uploaded_image_or_supported_file_and_an_id() {
        let image = |id: &str| {
            let ComposerFile::Uploaded(mut file) = uploaded(id, "chart.png", "image/png") else {
                unreachable!()
            };
            file.kind = "image".into();
            ComposerFile::Uploaded(file)
        };
        let (Thumbnail::Media(source, _), _) = image("file + 1").thumbnail_source().unwrap() else {
            panic!()
        };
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
            assert!(
                uploaded(id, "paper.pdf", "application/pdf")
                    .thumbnail_source()
                    .is_none()
            );
        }
        for (name, mime, expected) in [
            ("clip.mov", "video/quicktime", Kind::Video),
            ("notes.pdf", "application/pdf", Kind::Pdf),
            ("/path/paper", "APPLICATION/PDF; version=1.7", Kind::Pdf),
            ("movie", "Video/MP4; codecs=h264", Kind::Video),
            ("clip.webm", "video/webm", Kind::Video),
        ] {
            let (Thumbnail::Media(source, _), actual) =
                uploaded("id + 1", name, mime).thumbnail_source().unwrap()
            else {
                panic!()
            };
            assert_eq!(actual, expected);
            assert_eq!(
                preview::poster_url(&source.url().unwrap()),
                "/v1/files/id%20%2B%201?preview=1"
            );
        }
        for file in [
            uploaded("a", "clip.mov", "application/octet-stream"),
            uploaded("b", "notes.pdf", "application/pdf-fake"),
            uploaded("c", "chart.png", "image/png"),
            uploaded("d", "clip.mp4", "video/mp4/other"),
            uploaded("e", "clip.mov", "application/x-mpegURL"),
            uploaded("f", "movie.mp4", "audio/mp4"),
            uploaded("g", "list.M3U8", "video/mp4"),
            uploaded("h", "voice.mp3", "video/quicktime"),
            uploaded("i", "clip.mp4", "video/unknown"),
            local("guide.md", "text/markdown"),
        ] {
            assert!(file.thumbnail_source().is_none());
        }
        let (Thumbnail::Media(local, _), _) =
            local("chart.png", "image/png").thumbnail_source().unwrap()
        else {
            panic!()
        };
        assert!(local.url().is_err());
    }

    #[test]
    fn native_posters_require_a_matching_device_selection_and_never_request_audio() {
        for (name, mime, kind) in [
            ("pages.PDF", "application/pdf", Kind::Pdf),
            ("movie.MOV", "video/quicktime", Kind::Video),
        ] {
            let result = local(name, mime).thumbnail_source();
            if cfg!(target_os = "macos") || kind == Kind::Pdf {
                let (Thumbnail::Media(Source::Device(_), _), actual) = result.unwrap() else {
                    panic!("Expected a local poster");
                };
                assert_eq!(actual, kind);
            } else {
                assert!(result.is_none());
            }
        }
        for file in [
            local("movie.mp4", "audio/mp4"),
            local("alias.mp4", "application/vnd.apple.mpegurl"),
            local("playlist.m3u8", "video/mp4"),
            local("voice.m4a", "video/mp4"),
            local("music.mp3", "audio/mpeg"),
            local("fake.png", "application/pdf"),
            uploaded("audio", "voice.mp3", "audio/mpeg"),
        ] {
            assert!(file.thumbnail_source().is_none());
        }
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
