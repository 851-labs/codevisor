use crate::paths;
use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, checked};
use gpui::{App, Context, Image, ImageFormat};
use reqwest::{Method, header};
use serde::Deserialize;
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::io::AsyncWriteExt;

pub fn media(path: &str) -> bool {
    matches!(
        paths::extension(path).as_str(),
        "png"
            | "jpg"
            | "jpeg"
            | "webp"
            | "gif"
            | "bmp"
            | "ico"
            | "tiff"
            | "tif"
            | "svg"
            | "heic"
            | "avif"
            | "mov"
            | "mp4"
            | "m4v"
            | "webm"
            | "mkv"
            | "avi"
            | "pdf"
    )
}

pub async fn image(client: &Client, url: &str, limit: usize) -> Result<Arc<Image>> {
    let mut response = checked(client.request(Method::GET, url)?.send().await?).await?;
    let format = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .and_then(|mime| mime.split(';').next())
        .and_then(ImageFormat::from_mime_type)
        .context("Image format not supported")?;
    ensure!(
        response.content_length().unwrap_or(0) <= limit as u64,
        "Image too large"
    );
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await? {
        ensure!(data.len() + chunk.len() <= limit, "Image too large");
        data.extend_from_slice(&chunk);
    }
    Ok(Arc::new(Image::from_bytes(format, data)))
}

pub async fn preview(client: &Client, path: &str) -> Result<Arc<Image>> {
    let url = paths::fs("file", path);
    if matches!(
        paths::extension(path).as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "ico" | "svg" | "tiff" | "tif"
    ) && let Ok(full) = image(client, &url, 24 * 1024 * 1024).await
    {
        return Ok(full);
    }
    image(client, &format!("{url}&preview=1"), 4 * 1024 * 1024).await
}

pub fn download<T: 'static>(
    client: Client,
    url: String,
    name: &str,
    cx: &mut Context<T>,
    done: impl FnOnce(&mut T, Result<Option<PathBuf>>, &mut Context<T>) + 'static,
) {
    let name = suggested_name(name);
    let selected = cx.prompt_for_new_path(Path::new("."), Some(&name));
    cx.spawn(async move |weak, cx| {
        let result = match selected.await {
            Ok(Ok(Some(path))) => desktop_core::background(save(client, url, path))
                .await
                .map(Some),
            Ok(Err(err)) => Err(err),
            _ => Ok(None),
        };
        let _ = weak.update(cx, |this, cx| {
            done(this, result, cx);
            cx.notify();
        });
    })
    .detach();
}

fn suggested_name(name: &str) -> String {
    let leaf = name.rsplit(['/', '\\']).next().unwrap_or_default();
    if !paths::valid_leaf(leaf) {
        return "download".into();
    }
    leaf.replace([':', '*', '?', '"', '<', '>', '|'], "_")
}

async fn save(client: Client, url: String, path: PathBuf) -> Result<PathBuf> {
    let mut response = checked(client.request(Method::GET, &url)?.send().await?).await?;
    let parent = path.parent().context("Choose a directory")?.to_owned();
    let temporary =
        tokio::task::spawn_blocking(move || tempfile::NamedTempFile::new_in(parent)).await??;
    let (file, temp_path) = temporary.into_parts();
    let mut output = tokio::fs::File::from_std(file);
    while let Some(chunk) = response.chunk().await? {
        output.write_all(&chunk).await?;
    }
    output.flush().await?;
    drop(output);
    // Publish only a complete transfer at the location approved in the save panel.
    tokio::task::spawn_blocking(move || {
        temp_path.persist(&path)?;
        Ok(path)
    })
    .await?
}

#[derive(Deserialize)]
struct Uploaded {
    path: String,
}

pub async fn upload(client: Client, folder: String, files: Vec<PathBuf>) -> Result<usize> {
    let mut count = 0;
    let mut pending: Vec<_> = files
        .into_iter()
        .map(|path| (folder.clone(), path))
        .collect();
    while let Some((folder, file)) = pending.pop() {
        let name = file
            .file_name()
            .and_then(|s| s.to_str())
            .context("Invalid file name")?;
        ensure!(paths::valid_leaf(name), "Unsupported name: {name}");
        let target = paths::absolute(&folder, name);
        let info = tokio::fs::symlink_metadata(&file).await?;
        if info.is_dir() {
            let created: Uploaded = client
                .post(
                    "/v1/fs/mkdir",
                    &serde_json::json!({"path":target,"conflict":"keepBoth"}),
                )
                .await?;
            let mut entries = tokio::fs::read_dir(file).await?;
            while let Some(entry) = entries.next_entry().await? {
                pending.push((created.path.clone(), entry.path()));
            }
        } else if info.is_file() {
            let url = paths::fs("file", &target);
            let source = tokio::fs::File::open(file).await?;
            checked(
                client
                    .request(Method::PUT, &url)?
                    .body(source)
                    .send()
                    .await?,
            )
            .await?;
            count += 1;
        } else {
            anyhow::bail!("Can't upload a symlink or special file: {name}");
        }
    }
    Ok(count)
}

pub fn reveal(result: Result<Option<PathBuf>>, cx: &App) -> Option<String> {
    match result {
        Ok(Some(path)) => {
            cx.reveal_path(&path);
            None
        }
        Ok(None) => None,
        Err(err) => Some(err.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn download_suggestions_are_single_names() {
        assert_eq!(suggested_name("../../Users/a:b.md"), "a_b.md");
        assert_eq!(suggested_name(r"C:\a\file.md"), "file.md");
        assert_eq!(suggested_name("../.."), "download");
        assert!(media("movie.MOV"));
        assert!(!media("movie.mov.rs"));
    }
}
