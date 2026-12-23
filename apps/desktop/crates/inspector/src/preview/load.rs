use super::{Kind, picture, platform};
use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, checked};
use gpui::RenderImage;
use gpui_component::input::Rope;
use reqwest::{Method, Response};
use std::sync::Arc;
use tempfile::{Builder, TempPath};
use tokio::io::AsyncWriteExt;

pub(super) const DOCUMENT_LIMIT: u64 = 100 * 1024 * 1024;
const IMAGE_LIMIT: u64 = 24 * 1024 * 1024;
const POSTER_LIMIT: u64 = 4 * 1024 * 1024;

#[derive(Clone)]
pub(crate) struct Request {
    pub name: String,
    pub url: String,
    pub kind: Kind,
    pub size: Option<u64>,
    pub svg: Option<Rope>,
}

pub(super) enum Loaded {
    Picture(Arc<RenderImage>),
    Local(platform::File),
}

impl Request {
    pub(super) async fn load(self, client: Client) -> Result<Loaded> {
        if let Some(svg) = self.svg {
            return tokio::task::spawn_blocking(move || {
                picture::vector(svg.to_string().as_bytes(), picture::VECTOR_EDGE)
                    .map(Loaded::Picture)
            })
            .await?;
        }
        if self.kind.is_picture() {
            return match self.original(&client).await {
                Err(error) if self.kind == Kind::Image => poster(&client, &self.url)
                    .await
                    .map(Loaded::Picture)
                    .map_err(|_| error),
                result => result,
            };
        }
        let limit = if self.kind == Kind::Video {
            u64::MAX
        } else {
            DOCUMENT_LIMIT
        };
        check_size(self.size.unwrap_or(0), limit)?;
        self.stage(fetch(&client, &self.url).await?, limit).await
    }

    async fn original(&self, client: &Client) -> Result<Loaded> {
        let response = fetch(client, &self.url).await?;
        let length = response.content_length().or(self.size).unwrap_or(0);
        if length > IMAGE_LIMIT && native_image(&self.name, self.kind) {
            return self.stage(response, DOCUMENT_LIMIT).await;
        }
        let data = bytes(response, IMAGE_LIMIT).await?;
        let name = self.name.clone();
        let kind = self.kind;
        tokio::task::spawn_blocking(move || decode_picture(&name, kind, &data)).await?
    }

    async fn stage(&self, mut response: Response, limit: u64) -> Result<Loaded> {
        check_size(response.content_length().unwrap_or(0), limit)?;
        let mut file = Staging::create(&self.name, limit).await?;
        while let Some(chunk) = response.chunk().await? {
            file.write(&chunk).await?;
        }
        let path = file.finish().await?;
        let kind = self.kind;
        tokio::task::spawn_blocking(move || platform::File::prepare(path, kind))
            .await?
            .map(Loaded::Local)
    }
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

pub(crate) async fn inline(client: &Client, url: &str, name: &str) -> Result<Arc<RenderImage>> {
    if Kind::media(name) == Some(Kind::Svg) {
        let data = bytes(fetch(client, url).await?, POSTER_LIMIT).await?;
        tokio::task::spawn_blocking(move || picture::vector(&data, 860)).await?
    } else {
        poster(client, url).await
    }
}

pub(crate) fn poster_url(url: &str) -> String {
    let separator = if url.contains('?') { '&' } else { '?' };
    format!("{url}{separator}preview=1")
}

async fn poster(client: &Client, url: &str) -> Result<Arc<RenderImage>> {
    thumbnail(client, &poster_url(url), 2048).await
}

pub(crate) async fn thumbnail(client: &Client, url: &str, edge: u32) -> Result<Arc<RenderImage>> {
    let data = bytes(fetch(client, url).await?, POSTER_LIMIT).await?;
    tokio::task::spawn_blocking(move || picture::thumbnail(&data, edge)).await?
}

pub(crate) async fn fetch(client: &Client, url: &str) -> Result<Response> {
    checked(client.request(Method::GET, url)?.send().await?).await
}

pub(crate) async fn bytes(mut response: Response, limit: u64) -> Result<Vec<u8>> {
    let length = response.content_length().unwrap_or(0);
    check_size(length, limit)?;
    let mut bytes = Vec::with_capacity(length as usize);
    while let Some(chunk) = response.chunk().await? {
        check_size(bytes.len() as u64 + chunk.len() as u64, limit)?;
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

fn check_size(size: u64, limit: u64) -> Result<()> {
    ensure!(size <= limit, "This file is too large to preview here.");
    Ok(())
}

fn temporary_file(name: &str) -> Result<tempfile::NamedTempFile> {
    let extension = crate::paths::extension(name);
    ensure!(
        super::kind::valid_extension(&extension),
        "Invalid preview type"
    );
    Ok(Builder::new()
        .prefix("codevisor-preview-")
        .suffix(&format!(".{extension}"))
        .tempfile()?)
}

struct Staging {
    file: tokio::fs::File,
    path: TempPath,
    remaining: u64,
}

impl Staging {
    async fn create(name: &str, limit: u64) -> Result<Self> {
        let name = name.to_owned();
        let temp = tokio::task::spawn_blocking(move || temporary_file(&name)).await??;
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
    use super::{Kind, Staging, decode_picture};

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
