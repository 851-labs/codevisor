use crate::paths;
use anyhow::{Context as _, Result, ensure};
use desktop_core::{Client, checked, download_name};
use gpui::{App, AppContext, Context, Global, SharedString, Window};
use gpui_component::{WindowExt, notification::Notification};
use reqwest::Method;
use serde::Deserialize;
use std::{
    collections::HashSet,
    io::ErrorKind,
    path::{Path, PathBuf},
};
use tempfile::TempPath;
use tokio::io::AsyncWriteExt;

pub fn download<T: 'static>(
    client: Client,
    url: String,
    name: &str,
    cx: &mut Context<T>,
    done: impl FnOnce(&mut T, Result<Option<PathBuf>>, &mut Context<T>) + 'static,
) {
    let name = suggested_name(name);
    let selected = desktop_ui::prompt_for_new_path(cx, Path::new("."), &name);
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

pub fn suggested_name(name: &str) -> String {
    download_name::suggested(name, download_name::Source::Attachment)
}

pub async fn save(client: Client, url: String, path: PathBuf) -> Result<PathBuf> {
    let parent = path.parent().context("Choose a directory")?.to_owned();
    let temp_path = stage(client, url, parent).await?;
    tokio::task::spawn_blocking(move || {
        temp_path.persist(&path)?;
        Ok(path)
    })
    .await?
}

pub async fn stage(client: Client, url: String, parent: PathBuf) -> Result<TempPath> {
    let response = checked(client.request(Method::GET, &url)?.send().await?).await?;
    stage_response(response, parent, u64::MAX).await
}

pub(super) async fn stage_response(
    mut response: reqwest::Response,
    parent: PathBuf,
    limit: u64,
) -> Result<TempPath> {
    let length = response.content_length();
    ensure!(
        length.is_none_or(|size| size <= limit),
        "This file is too large."
    );
    let temporary =
        tokio::task::spawn_blocking(move || tempfile::NamedTempFile::new_in(parent)).await??;
    let (file, temp_path) = temporary.into_parts();
    let mut output = tokio::fs::File::from_std(file);
    let mut total = 0u64;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(reqwest::Error::without_url)?
    {
        ensure!(
            (chunk.len() as u64) <= limit - total,
            "This file is too large."
        );
        total += chunk.len() as u64;
        output.write_all(&chunk).await?;
    }
    ensure!(
        length.is_none_or(|size| size == total),
        "The file transfer was incomplete."
    );
    output.flush().await?;
    drop(output);
    Ok(temp_path)
}

#[derive(Default)]
struct Downloads(HashSet<SharedString>);
impl Global for Downloads {}

pub fn download_original(
    client: Client,
    url: String,
    name: &str,
    window: &mut Window,
    cx: &mut App,
) {
    let name = SharedString::from(suggested_name(name));
    if !cx.default_global::<Downloads>().0.insert(name.clone()) {
        return;
    }
    window.push_notification(
        Notification::info(format!("Downloading {name}…")).id1::<Downloads>(name.clone()),
        cx,
    );
    let handle = window.window_handle();
    cx.spawn(async move |cx| {
        let filename = name.clone();
        let result = desktop_core::background(async move {
            let directory =
                dirs::download_dir().context("No Downloads folder. Use Save As instead.")?;
            let staged = stage(client, url, directory.clone()).await?;
            tokio::task::spawn_blocking(move || place(staged, &directory, &filename)).await?
        })
        .await;
        cx.update_global::<Downloads, _>(|downloads, _| downloads.0.remove(&name));
        let _ = cx.update_window(handle, move |_, window, cx| {
            let notice = match result {
                Ok(path) => {
                    let file = path.file_name().unwrap_or_default().to_string_lossy();
                    Notification::success(format!("Downloaded {file}"))
                        .on_click(move |_, _, cx| cx.reveal_path(&path))
                }
                Err(error) => Notification::error(error.to_string()).title("Unable to Download"),
            };
            window.push_notification(notice.id1::<Downloads>(name), cx);
        });
    })
    .detach();
}

pub fn place(staged: TempPath, directory: &Path, name: &str) -> Result<PathBuf> {
    place_item(staged, directory, &suggested_name(name), false)
}

pub(super) fn place_item(
    mut staged: TempPath,
    directory: &Path,
    name: &str,
    folder: bool,
) -> Result<PathBuf> {
    ensure!(
        download_name::is_portable_component(name),
        "Invalid download name."
    );
    let stem = if folder {
        name
    } else {
        Path::new(name)
            .file_stem()
            .and_then(|s| s.to_str())
            .context("Missing file name")?
    };
    let extension = &name[stem.len()..];
    for copy in 1..=10_000 {
        let target = if copy == 1 {
            directory.join(name)
        } else {
            directory.join(format!("{stem} {copy}{extension}"))
        };
        match staged.persist_noclobber(&target) {
            Ok(()) => return Ok(target),
            Err(error)
                if error.error.kind() == ErrorKind::AlreadyExists
                    || target.symlink_metadata().is_ok() =>
            {
                staged = error.path
            }
            Err(error) => return Err(error.error.into()),
        }
    }
    anyhow::bail!("No free file name. Use Save As instead.")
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
    }

    #[test]
    fn placing_an_attachment_uses_only_its_leaf_name_inside_the_chosen_folder() {
        let parent = tempfile::tempdir().unwrap();
        let folder = parent.path().join("downloads");
        std::fs::create_dir(&folder).unwrap();
        let staged = tempfile::NamedTempFile::new_in(&folder)
            .unwrap()
            .into_temp_path();
        let target = place(staged, &folder, "../nested/../a:b.md").unwrap();
        assert_eq!(target, folder.join("a_b.md"));
        assert!(target.is_file());
    }

    #[test]
    fn download_numbers_copies_without_overwriting_or_moving_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        for (name, first, next) in [
            ("photo.jpg", "photo.jpg", "photo 2.jpg"),
            ("archive.tar.gz", "archive.tar.gz", "archive.tar 2.gz"),
            (".env", ".env", ".env 2"),
            ("résumé", "résumé", "résumé 2"),
            ("NUL.png. ", "download-NUL.png", "download-NUL 2.png"),
            ("a\u{202e}txt.exe", "download", "download 2"),
        ] {
            let publish = |bytes: &[u8]| {
                let staged = tempfile::NamedTempFile::new_in(dir.path())
                    .unwrap()
                    .into_temp_path();
                std::fs::write(&staged, bytes).unwrap();
                place(staged, dir.path(), name).unwrap()
            };
            let original = publish(b"first");
            let duplicate = publish(b"second");
            assert_eq!(original, dir.path().join(first));
            assert_eq!(duplicate, dir.path().join(next));
            assert_eq!(std::fs::read(original).unwrap(), b"first");
            assert_eq!(std::fs::read(duplicate).unwrap(), b"second");
        }
    }
}
