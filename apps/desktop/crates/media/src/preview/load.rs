mod local_image;
#[cfg(test)]
mod remote;

use super::{
    DeviceFile, Kind, Source,
    device::{ATTACHMENT_LIMIT, Input},
    picture, platform,
};
use anyhow::{Context as _, Result, ensure};
use desktop_core::Client;
use gpui::RenderImage;
use gpui_component::input::Rope;
use reqwest::{Method, Response};
use std::sync::Arc;
use tempfile::{Builder, TempPath};
use tokio::io::AsyncWriteExt;

pub(super) const DOCUMENT_LIMIT: u64 = 100 * 1024 * 1024;
pub(super) const IMAGE_LIMIT: u64 = 24 * 1024 * 1024;
pub(super) const POSTER_LIMIT: u64 = 4 * 1024 * 1024;
const PNG_POSTER_LIMIT: u64 = 1024 * 1024;
pub(super) static POSTER_DOWNLOADS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

#[derive(Clone)]
pub struct Request {
    pub name: String,
    pub url: String,
    pub kind: Kind,
    pub size: Option<u64>,
    pub text: Option<Rope>,
}

pub(super) enum Loaded {
    Picture(Arc<RenderImage>),
    FrameImage { image: Arc<RenderImage>, bytes: u64 },
    Model(super::model::Asset),
    Local(platform::File),
}

impl DeviceFile {
    pub async fn thumbnail(&self, kind: Kind, edge: u32) -> Result<Arc<RenderImage>> {
        ensure!(
            self.supports_thumbnail(kind) && (1..=2048).contains(&edge),
            "Unsupported thumbnail"
        );
        if kind == Kind::Model {
            return super::ModelPoster::local(self, edge).await;
        }
        #[cfg(target_os = "macos")]
        if matches!(kind, Kind::Pdf | Kind::Video) {
            return platform::poster(self, kind, edge).await;
        }
        #[cfg(not(target_os = "macos"))]
        if kind == Kind::Pdf {
            return super::pdf::poster(self, edge).await;
        }
        if kind == Kind::Image {
            return local_image::thumbnail(self, edge).await;
        }
        let data = self.bytes(POSTER_LIMIT).await?;
        tokio::task::spawn_blocking(move || picture::vector(&data, edge)).await?
    }
}

impl Request {
    pub(super) async fn load(self, source: Source) -> Result<Loaded> {
        if let Source::Server(client) = &source
            && client.is_worktree_preview()
        {
            return self.load_frame_image(client).await;
        }
        if self.kind == Kind::Model {
            return super::model::Asset::load(self, source)
                .await
                .map(Loaded::Model);
        }
        match source {
            Source::Device(file) => self.device(file).await,
            Source::Original(client) => self.server(client, false).await,
            Source::Server(client) => self.server(client, true).await,
        }
    }

    async fn device(self, file: DeviceFile) -> Result<Loaded> {
        let input = file.preview_input(self.kind).await?;
        let native = input.size > IMAGE_LIMIT && native_image(&self.name, self.kind);
        if self.kind.is_picture() && !native {
            return self.decode(input.bytes(IMAGE_LIMIT).await?).await;
        }
        let path = stage_device(input, &self.name, self.kind).await?;
        self.prepare(path).await
    }

    async fn server(self, client: Client, allow_poster: bool) -> Result<Loaded> {
        if let Some(svg) = self.text {
            ensure!(self.kind == Kind::Svg, "Invalid preview type");
            return tokio::task::spawn_blocking(move || {
                picture::vector(svg.to_string().as_bytes(), picture::VECTOR_EDGE)
                    .map(Loaded::Picture)
            })
            .await?;
        }
        if self.kind.is_picture() {
            return match self.original(&client).await {
                Err(error) if allow_poster && self.kind == Kind::Image => {
                    poster(&client, &self.url)
                        .await
                        .map(Loaded::Picture)
                        .map_err(|_| error)
                }
                result => result,
            };
        }
        let limit = native_limit(self.kind);
        check_size(self.size.unwrap_or(0), limit)?;
        self.stage(fetch(&client, &self.url).await?, limit).await
    }

    async fn original(&self, client: &Client) -> Result<Loaded> {
        let response = fetch(client, &self.url).await?;
        let length = response.content_length().or(self.size).unwrap_or(0);
        if length > IMAGE_LIMIT && native_image(&self.name, self.kind) {
            return self.stage(response, DOCUMENT_LIMIT).await;
        }
        self.decode(bytes(response, IMAGE_LIMIT).await?).await
    }

    async fn decode(&self, data: Vec<u8>) -> Result<Loaded> {
        let name = self.name.clone();
        let kind = self.kind;
        tokio::task::spawn_blocking(move || decode_picture(&name, kind, &data)).await?
    }

    async fn stage(&self, mut response: Response, limit: u64) -> Result<Loaded> {
        check_size(response.content_length().unwrap_or(0), limit)?;
        let mut file = Staging::create(&self.name, limit).await?;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(reqwest::Error::without_url)?
        {
            file.write(&chunk).await?;
        }
        self.prepare(file.finish().await?).await
    }

    async fn prepare(&self, path: TempPath) -> Result<Loaded> {
        let kind = self.kind;
        tokio::task::spawn_blocking(move || platform::File::prepare(path, kind))
            .await?
            .map(Loaded::Local)
    }
}

fn native_limit(kind: Kind) -> u64 {
    if kind == Kind::Video {
        ATTACHMENT_LIMIT
    } else {
        DOCUMENT_LIMIT
    }
}

pub(super) async fn stage_device(input: Input<'_>, name: &str, kind: Kind) -> Result<TempPath> {
    ensure!(Kind::binary(name) == Some(kind), "Invalid preview type");
    let limit = native_limit(kind);
    check_size(input.size, limit)?;
    input.stage(preview_file(name).await?, limit).await
}

fn native_image(name: &str, kind: Kind) -> bool {
    cfg!(target_os = "macos") && kind == Kind::Image && Kind::media(name) == Some(Kind::Image)
}

fn decode_picture(name: &str, kind: Kind, data: &[u8]) -> Result<Loaded> {
    if kind == Kind::Svg {
        return picture::vector(data, picture::VECTOR_EDGE).map(Loaded::Picture);
    }
    match picture::raster(data) {
        Ok(image) => Ok(Loaded::Picture(image)),
        Err(_) if native_image(name, kind) => {
            let mut file = temporary_file(name)?;
            std::io::Write::write_all(&mut file, data)?;
            platform::File::prepare(file.into_temp_path(), kind).map(Loaded::Local)
        }
        Err(error) => Err(error),
    }
}

pub async fn inline(client: &Client, url: &str, name: &str) -> Result<Arc<RenderImage>> {
    if Kind::media(name) == Some(Kind::Svg) {
        let data = bytes(fetch(client, url).await?, POSTER_LIMIT).await?;
        tokio::task::spawn_blocking(move || picture::vector(&data, 860)).await?
    } else {
        poster(client, url).await
    }
}

pub fn poster_url(url: &str) -> String {
    let separator = if url.contains('?') { '&' } else { '?' };
    format!("{url}{separator}preview=1")
}

async fn poster(client: &Client, url: &str) -> Result<Arc<RenderImage>> {
    thumbnail(client, &poster_url(url), 2048).await
}

pub async fn thumbnail(client: &Client, url: &str, edge: u32) -> Result<Arc<RenderImage>> {
    let data = bytes(fetch(client, url).await?, POSTER_LIMIT).await?;
    tokio::task::spawn_blocking(move || picture::thumbnail(&data, edge)).await?
}

pub async fn png_poster(client: &Client, url: &str, edge: u32) -> Result<Arc<RenderImage>> {
    let slot = POSTER_DOWNLOADS.acquire().await?;
    let response = fetch(client, &poster_url(url)).await?;
    let data = poster_bytes(response).await?;
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        picture::thumbnail(&data, edge)
    })
    .await?
}

async fn poster_bytes(response: Response) -> Result<Vec<u8>> {
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next());
    ensure!(
        response.status() == reqwest::StatusCode::OK
            && content_type.is_some_and(|mime| mime.trim().eq_ignore_ascii_case("image/png")),
        "Expected a preview PNG"
    );
    let data = bytes(response, PNG_POSTER_LIMIT).await?;
    ensure!(
        data.starts_with(b"\x89PNG\r\n\x1a\n"),
        "Invalid preview PNG"
    );
    Ok(data)
}

pub async fn fetch(client: &Client, url: &str) -> Result<Response> {
    let response = client
        .request(Method::GET, url)?
        .send()
        .await
        .map_err(reqwest::Error::without_url)?;
    ensure!(
        response.status().is_success(),
        "File request failed ({})",
        response.status()
    );
    Ok(response)
}

pub async fn bytes(mut response: Response, limit: u64) -> Result<Vec<u8>> {
    let length = response.content_length().unwrap_or(0);
    check_size(length, limit)?;
    let mut bytes = Vec::with_capacity(length as usize);
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(reqwest::Error::without_url)?
    {
        check_size(bytes.len() as u64 + chunk.len() as u64, limit)?;
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub(super) fn check_size(size: u64, limit: u64) -> Result<()> {
    ensure!(size <= limit, "This file is too large to preview here.");
    Ok(())
}

async fn preview_file(name: &str) -> Result<tempfile::NamedTempFile> {
    let name = name.to_owned();
    tokio::task::spawn_blocking(move || temporary_file(&name)).await?
}

fn temporary_file(name: &str) -> Result<tempfile::NamedTempFile> {
    let extension = crate::paths::extension(name);
    ensure!(
        super::kind::valid_extension(&extension),
        "Invalid preview type"
    );
    Builder::new()
        .prefix("codevisor-preview-")
        .suffix(&format!(".{extension}"))
        .tempfile()
        .context("Couldn’t prepare a temporary preview file.")
}

struct Staging {
    file: tokio::fs::File,
    path: TempPath,
    remaining: u64,
}

impl Staging {
    async fn create(name: &str, limit: u64) -> Result<Self> {
        let temp = preview_file(name).await?;
        let (file, path) = temp.into_parts();
        Ok(Self {
            file: tokio::fs::File::from_std(file),
            path,
            remaining: limit,
        })
    }

    async fn write(&mut self, chunk: &[u8]) -> Result<()> {
        check_size(chunk.len() as u64, self.remaining)?;
        self.remaining -= chunk.len() as u64;
        self.file.write_all(chunk).await?;
        Ok(())
    }

    async fn finish(mut self) -> Result<TempPath> {
        self.file
            .flush()
            .await
            .context("Could not prepare preview")?;
        Ok(self.path)
    }
}

#[cfg(test)]
mod tests {
    use super::{
        DeviceFile, Kind, Loaded, Request, Source, Staging, decode_picture, poster_bytes, remote,
    };

    fn device_request(name: &str, kind: Kind) -> Request {
        Request {
            name: name.into(),
            kind,
            url: String::new(),
            size: None,
            text: None,
        }
    }

    #[tokio::test]
    async fn pasted_images_decode_at_viewer_resolution_independently_of_the_chip() {
        let svg = r#"<svg xmlns="http://www.w3.org/2000/svg" width="4" height="1"/>"#;
        let image = gpui::Image::from_bytes(gpui::ImageFormat::Svg, svg.as_bytes().to_vec());
        let file = DeviceFile::image(image.into());
        let thumbnail = file.thumbnail(Kind::Svg, 192).await.unwrap();
        assert_eq!(thumbnail.size(0).width.0, 192);
        assert_eq!(thumbnail.size(0).height.0, 48);
        let Loaded::Picture(original) = device_request("pasted.svg", Kind::Svg)
            .load(Source::Device(file))
            .await
            .unwrap()
        else {
            panic!("Expected a rendered image");
        };
        assert_eq!(original.size(0).width.0, 2048);
        assert_eq!(original.size(0).height.0, 512);
    }

    #[tokio::test]
    async fn server_posters_require_a_complete_bounded_png_and_never_accept_original_media() {
        let response = |status: u16, mime: &str, body: Vec<u8>| {
            gpui::http_client::Response::builder()
                .status(status)
                .header("Content-Type", mime)
                .body(body)
                .unwrap()
                .into()
        };
        let png = remote::poster();
        let data = poster_bytes(response(200, "image/png", png.clone()))
            .await
            .unwrap();
        assert_eq!(
            super::picture::thumbnail(&data, 480)
                .unwrap()
                .as_bytes(0)
                .unwrap(),
            &[30, 20, 10, 255]
        );
        let mut large = png.clone();
        large.resize(1024 * 1024 + 1, 0);
        for invalid in [
            response(200, "image/png", large),
            response(200, "image/png", b"%PDF-1.7".to_vec()),
            response(200, "video/mp4", png.clone()),
            response(206, "image/png", png.clone()),
            response(302, "image/png", png),
        ] {
            assert!(poster_bytes(invalid).await.is_err());
        }
    }

    #[tokio::test]
    async fn native_video_preparation_uses_a_temporary_file_of_the_requested_type() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clip.mov");
        let movie = super::super::video::tests::local_movie();
        std::fs::write(&path, &movie).unwrap();
        let source = Source::Device(DeviceFile::selected(path.clone()).unwrap());
        assert!(
            device_request("clip.pdf", Kind::Video)
                .load(source.clone())
                .await
                .is_err()
        );
        let prepared = device_request("clip.mov", Kind::Video)
            .load(source)
            .await
            .unwrap();
        assert!(matches!(prepared, Loaded::Local(_)));
        #[cfg(not(target_os = "macos"))]
        if let Loaded::Local(file) = &prepared {
            assert_ne!(file.path.to_path_buf(), path);
            assert_eq!(std::fs::read(&file.path).unwrap(), movie);
        }
        drop(prepared);
        assert_eq!(std::fs::read(&path).unwrap(), movie);
    }

    #[test]
    fn a_failed_svg_or_disguised_file_does_not_enter_the_native_image_viewer() {
        assert!(decode_picture("image.svg", Kind::Svg, b"<html>").is_err());
        assert!(decode_picture("image.exe", Kind::Image, b"not an image").is_err());
        #[cfg(target_os = "macos")]
        assert!(matches!(
            decode_picture("photo.heic", Kind::Image, b"unsupported image bytes"),
            Ok(super::Loaded::Local(_))
        ));
    }

    #[tokio::test]
    async fn preview_files_keep_only_the_type_and_are_removed_after_use() {
        let mut file = Staging::create("../../private notes.PDF", 7).await.unwrap();
        file.write(b"%PDF").await.unwrap();
        file.write(b"-1.").await.unwrap();
        let prepared = file.finish().await.unwrap();
        let path = prepared.to_path_buf();
        assert_eq!(path.extension().unwrap(), "pdf");
        assert!(
            !path
                .file_name()
                .unwrap()
                .to_string_lossy()
                .contains("private")
        );
        assert_eq!(std::fs::read(&path).unwrap(), b"%PDF-1.");
        drop(prepared);
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn chunked_previews_enforce_the_limit_and_cancel_incomplete_files() {
        let mut file = Staging::create("report.pdf", 5).await.unwrap();
        let path = file.path.to_path_buf();
        file.write(b"123").await.unwrap();
        assert!(file.write(b"456").await.is_err());
        drop(file);
        assert!(!path.exists());
        assert!(Staging::create("report.pdf:stream", 5).await.is_err());
    }
}
