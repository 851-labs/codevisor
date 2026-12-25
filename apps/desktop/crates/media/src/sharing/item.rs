use crate::{preview, transfer};
use anyhow::{Context, Result, ensure};
use desktop_core::{Client, download_name};
use std::{future::Future, os::unix::fs::PermissionsExt, path::PathBuf, time::Duration};
use tempfile::{TempDir, TempPath};
use tokio::task::spawn_blocking;

pub(super) const LIMIT: u64 = 500 * 1024 * 1024;

pub(super) struct Item {
    _owner: TempDir,
    pub path: PathBuf,
}

pub(super) async fn fetch(client: Client, url: String, directory: PathBuf) -> Result<TempPath> {
    ensure!(
        url.starts_with("/v1/files/") || url.starts_with("/v1/fs/file?path="),
        "Unsupported file source."
    );
    client
        .verify_connection()
        .await
        .context("The file source changed.")?;
    let response = preview::fetch(&client, &url).await?;
    ensure!(
        response.status() == reqwest::StatusCode::OK,
        "The file is unavailable."
    );
    let file = transfer::stage_response(response, directory, LIMIT).await?;
    client
        .verify_connection()
        .await
        .context("The file source changed.")?;
    Ok(file)
}

pub(super) async fn prepare<F>(name: String, read: impl FnOnce(PathBuf) -> F) -> Result<Item>
where
    F: Future<Output = Result<TempPath>>,
{
    let directory = spawn_blocking(private_directory).await??;
    let transfer = read(directory.path().to_owned());
    let copy = tokio::time::timeout(Duration::from_secs(180), transfer)
        .await
        .context("The file transfer timed out.")?
        .context("Couldn’t prepare a copy of the file.")?;
    spawn_blocking(move || Item::finish(directory, copy, &name)).await?
}

pub(super) fn private_directory() -> Result<TempDir> {
    tempfile::Builder::new()
        .prefix("codevisor-share-")
        .permissions(std::fs::Permissions::from_mode(0o700))
        .tempdir()
        .context("Couldn’t create a temporary sharing folder.")
}

impl Item {
    pub(super) fn finish(directory: TempDir, copy: TempPath, name: &str) -> Result<Self> {
        ensure!(
            download_name::is_portable_component(name),
            "Invalid file name."
        );
        ensure!(
            copy.parent() == Some(directory.path()),
            "Invalid sharing location."
        );
        let meta = copy
            .symlink_metadata()
            .context("The temporary file is missing.")?;
        ensure!(
            meta.is_file() && meta.len() <= LIMIT,
            "Unable to share this file."
        );
        let path = directory.path().join(name);
        copy.persist_noclobber(&path)
            .context("Couldn’t prepare the sharing file.")?;
        Ok(Self {
            _owner: directory,
            path,
        })
    }
}
