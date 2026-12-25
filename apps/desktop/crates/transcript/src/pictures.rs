use crate::{
    attachment::{File, Preview},
    media::{Link, attachment_id, attachment_name, in_document, leaf, link},
    previews::{Thumbnail, Thumbnails},
};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use desktop_core::{Client, segment};
use desktop_media::preview;
use gpui::{Entity, Image, ImageCacheError, ImageFormat, ImageSource, RenderImage};
use std::sync::Arc;

const IMAGE_LIMIT: usize = 32 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Source {
    File(String),
    Path { session: String, path: String },
    Inline(Arc<str>),
    Device(preview::DeviceFile),
}

impl Source {
    pub fn markdown(target: &str) -> Option<Self> {
        if let Some(id) = attachment_id(target) {
            return Some(Self::File(id));
        }
        inline_payload(target)?;
        Some(Self::Inline(target.into()))
    }

    pub fn url(&self) -> Result<String> {
        match self {
            Self::File(id) => {
                ensure!(crate::media::valid_id(id), "Invalid attachment");
                Ok(format!("/v1/files/{}", segment(id)))
            }
            Self::Path { path, session } => {
                ensure!(!path.is_empty() && !session.is_empty(), "Invalid file path");
                Ok(format!(
                    "/v1/fs/file?path={}&sessionId={}",
                    segment(path),
                    segment(session)
                ))
            }
            Self::Inline(_) | Self::Device(_) => anyhow::bail!("No server location for this file"),
        }
    }

    pub async fn bytes(&self, client: &Client, limit: u64) -> Result<Vec<u8>> {
        match self {
            Self::Device(file) => file.bytes(limit).await,
            Self::Inline(uri) => {
                let image = inline_image(uri)?;
                ensure!(image.bytes.len() as u64 <= limit, "Image too large");
                Ok(image.bytes)
            }
            _ => preview::bytes(preview::fetch(client, &self.url()?).await?, limit).await,
        }
    }

    pub async fn thumbnail(self, name: String, client: Client) -> Result<Arc<RenderImage>> {
        if let Self::Inline(uri) = self {
            return render_inline(uri).await;
        }
        preview::inline(&client, &self.url()?, &name).await
    }
}

pub(crate) async fn render_inline(uri: Arc<str>) -> Result<Arc<RenderImage>> {
    tokio::task::spawn_blocking(move || {
        let image = inline_image(&uri)?;
        render_image(&image.bytes, image.format == ImageFormat::Svg)
    })
    .await?
}

pub(crate) async fn clipboard_image(
    file: File,
    client: Client,
    loaded: Option<Arc<RenderImage>>,
) -> Result<arboard::ImageData<'static>> {
    let image = if let Some(image) = loaded {
        image
    } else if let Source::Inline(uri) = file.source {
        render_inline(uri).await?
    } else {
        let Preview::Media(kind) = file.preview else {
            anyhow::bail!("Not an image");
        };
        let data = file.source.bytes(&client, IMAGE_LIMIT as u64).await?;
        tokio::task::spawn_blocking(move || render_image(&data, kind == preview::Kind::Svg))
            .await??
    };
    tokio::task::spawn_blocking(move || pixels(&image)).await?
}

fn pixels(image: &RenderImage) -> Result<arboard::ImageData<'static>> {
    let size = image.size(0);
    let mut bytes = image
        .as_bytes(0)
        .ok_or_else(|| anyhow::anyhow!("No image to copy"))?
        .to_vec();
    for pixel in bytes.as_chunks_mut::<4>().0 {
        pixel.swap(0, 2);
    }
    Ok(arboard::ImageData {
        width: size.width.0 as usize,
        height: size.height.0 as usize,
        bytes: bytes.into(),
    })
}

fn render_image(bytes: &[u8], vector: bool) -> Result<Arc<RenderImage>> {
    if vector {
        preview::vector(bytes, 2048)
    } else {
        preview::raster(bytes)
    }
}

fn inline_payload(uri: &str) -> Option<(ImageFormat, &str)> {
    let (mime, data) = uri.strip_prefix("data:")?.split_once(";base64,")?;
    let format = ImageFormat::from_mime_type(mime.split(';').next()?)?;
    (!data.is_empty() && data.len() <= IMAGE_LIMIT).then_some((format, data))
}

pub(crate) fn inline_image(uri: &str) -> Result<Image> {
    let (format, data) =
        inline_payload(uri).ok_or_else(|| anyhow::anyhow!("Unsupported image or invalid size"))?;
    Ok(Image::from_bytes(format, STANDARD.decode(data)?))
}

pub(crate) fn markdown_image(
    cache: &Entity<Thumbnails>,
    row: &str,
    target: &str,
    files: &[File],
) -> ImageSource {
    cached_image(cache, row, markdown_target(target, files))
}

pub(crate) fn document_image(
    cache: &Entity<Thumbnails>,
    document: &Source,
    target: &str,
) -> ImageSource {
    let key = document_target(document, target);
    cached_image(cache, "lightbox", key)
}

fn document_target(document: &Source, target: &str) -> Option<(Source, String)> {
    if matches!(document, Source::Device(_)) && !target.starts_with("data:") {
        return None;
    }
    markdown_target(target, &[]).or_else(|| relative_image(document, target))
}

fn markdown_target(target: &str, files: &[File]) -> Option<(Source, String)> {
    if let Some(id) = attachment_id(target) {
        let source = Source::File(id);
        let name = files
            .iter()
            .find(|file| file.source == source)
            .map(|file| file.name.clone())
            .or_else(|| attachment_name(target))
            .unwrap_or_default();
        return Some((source, name));
    }
    if !target.starts_with("data:") {
        return None;
    }
    if let Some(file) = files
        .iter()
        .find(|file| matches!(&file.source, Source::Inline(uri) if uri.as_ref() == target))
    {
        return Some((file.source.clone(), file.name.clone()));
    }
    Some((Source::markdown(target)?, String::new()))
}

fn relative_image(document: &Source, target: &str) -> Option<(Source, String)> {
    let Source::Path {
        session,
        path: document,
    } = document
    else {
        return None;
    };
    let Link::File { path, .. } = link(target)? else {
        return None;
    };
    if path.starts_with(['/', '\\', '~'])
        || path.contains(':')
        || path.split(['/', '\\']).any(|part| part == "..")
    {
        return None;
    }
    let name = leaf(&path)?;
    if !preview::Kind::media(name)?.is_picture() {
        return None;
    }
    Some((
        Source::Path {
            session: session.clone(),
            path: in_document(document, &path)?,
        },
        name.to_owned(),
    ))
}

fn cached_image(
    cache: &Entity<Thumbnails>,
    row: &str,
    key: Option<(Source, String)>,
) -> ImageSource {
    let key = key.map(|(source, name)| Thumbnail::Media(source, name));
    let cache = cache.clone();
    let row = row.to_owned();
    ImageSource::Custom(Arc::new(move |_, cx| {
        let Some(key) = &key else {
            return Some(Err(ImageCacheError::Asset("Unsupported image".into())));
        };
        cache.update(cx, |cache, cx| cache.get(key.clone(), &row, cx))
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clipboard_pixels_are_straight_rgba_and_leave_the_viewer_unchanged() {
        let mut image = tiny_skia::Pixmap::new(2, 1).unwrap();
        image.pixels_mut()[0] = tiny_skia::ColorU8::from_rgba(255, 0, 0, 128).premultiply();
        let rendered = preview::raster(&image.encode_png().unwrap()).unwrap();
        let clipboard = pixels(&rendered).unwrap();
        assert_eq!((clipboard.width, clipboard.height), (2, 1));
        assert_eq!(clipboard.bytes.as_ref(), &[255, 0, 0, 128, 0, 0, 0, 0]);
        assert_eq!(&rendered.as_bytes(0).unwrap()[..4], &[0, 0, 255, 128]);
    }

    #[tokio::test]
    async fn inline_png_reaches_the_renderer_and_unsupported_data_is_rejected() {
        let uri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        let rendered = render_inline(uri.into()).await.unwrap();
        assert_eq!(rendered.size(0).width.0, 1);
        assert_eq!(rendered.size(0).height.0, 1);
        for invalid in [
            "data:text/html;base64,YWJj",
            "data:image/png;base64,???",
            "file:///private.png",
        ] {
            assert!(inline_image(invalid).is_err());
        }
    }

    #[test]
    fn original_routes_encode_ids_and_session_paths_without_accepting_preview_overrides() {
        let id = attachment_id("https://attachments.codevisor.invalid/a%20b%23c?name=image.png")
            .unwrap();
        assert_eq!(Source::File(id).url().unwrap(), "/v1/files/a%20b%23c");
        for invalid in ["..", "a/b", "a\\b", "a\0b"] {
            assert!(Source::File(invalid.into()).url().is_err());
        }
        let source = Source::Path {
            session: "a+b".into(),
            path: "a?foo&preview=1".into(),
        };
        assert_eq!(
            source.url().unwrap(),
            "/v1/fs/file?path=a%3Ffoo%26preview%3D1&sessionId=a%2Bb"
        );
        assert!(
            Source::Inline("data:image/png;base64,QQ==".into())
                .url()
                .is_err()
        );
    }

    #[test]
    fn a_device_document_can_render_inline_images_without_fetching_other_files() {
        let path = if cfg!(windows) {
            r"C:\picked\guide.md"
        } else {
            "/picked/guide.md"
        };
        let document = Source::Device(preview::DeviceFile::selected(path.into()).unwrap());
        for target in [
            "assets/photo.png",
            "file:///picked/photo.png",
            "https://attachments.codevisor.invalid/image?name=photo.png",
            "https://example.invalid/external.png",
            "data:text/html;base64,QQ==",
        ] {
            assert!(document_target(&document, target).is_none(), "{target}");
        }
        let uri = "data:image/png;base64,QQ==";
        let (source, _) = document_target(&document, uri).unwrap();
        assert_eq!(source, Source::Inline(uri.into()));
    }

    #[test]
    fn only_path_documents_can_load_images_from_their_own_directory() {
        let document = Source::Path {
            session: "one".into(),
            path: "docs/guide.md".into(),
        };
        let (source, name) = relative_image(&document, "./assets/hello%20world.png").unwrap();
        assert_eq!(name, "hello world.png");
        assert_eq!(
            source.url().unwrap(),
            "/v1/fs/file?path=docs%2Fassets%2Fhello%20world.png&sessionId=one"
        );
        assert!(relative_image(&Source::File("saved".into()), "image.png").is_none());
        for target in [
            "../sibling.png",
            "%2e%2e/other.svg",
            "folder%5C..%5Cother.jpg",
            "/etc/secret.png",
            "~/secret.png",
            "file:///tmp/private.png",
            r"C:\Windows\secret.png",
            r"\\server\share\secret.png",
            "//server/image.png",
            "https://example.org/external.svg",
            "http://localhost/file.jpg",
            "photo.png?url=https://example.org/test.png",
            "docs/page.html",
            "dir/film.mp4",
            "file.svg:stream",
        ] {
            assert!(relative_image(&document, target).is_none(), "{target}");
        }
    }

    #[test]
    fn markdown_can_only_load_inline_images_and_codevisor_file_ids() {
        for uri in [
            "https://example.org/track.png",
            "https://attachments.codevisor.invalid.example.org/evil.png",
            "http://localhost/other",
            "file:///tmp/foo.png",
            "//other/image",
            "data:text/html;base64,QQ==",
            "https://attachments.codevisor.invalid/%2e%2e",
        ] {
            assert!(Source::markdown(uri).is_none(), "{uri}");
        }
        assert_eq!(
            Source::markdown("https://attachments.codevisor.invalid/a?name=foo.png"),
            Some(Source::File("a".into()))
        );
    }
}
