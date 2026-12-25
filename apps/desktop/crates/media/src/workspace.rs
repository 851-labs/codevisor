#[cfg(test)]
mod tests;

use crate::{clipboard, transfer};
use anyhow::{Context as _, Result, ensure};
use desktop_core::{WorkspaceFile, download_name};
use std::{
    fs::File,
    io::Seek,
    path::{Path, PathBuf},
    time::Duration,
};
use tempfile::{TempDir, TempPath};
use tokio::task::spawn_blocking;

pub(super) const MAX_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ENTRIES: usize = 10_000;
const UNAVAILABLE: &str = "Can’t use the Downloads folder. Choose a different save location.";

pub async fn download(files: Vec<WorkspaceFile>) -> Result<Vec<PathBuf>> {
    let directory = spawn_blocking(dirs::download_dir)
        .await?
        .filter(|path| path.is_absolute())
        .context(UNAVAILABLE)?;
    download_into(files, &directory).await
}

async fn download_into(files: Vec<WorkspaceFile>, directory: &Path) -> Result<Vec<PathBuf>> {
    let count = files.len();
    ensure!(count > 0, "Select files to download.");
    let mut saved = Vec::with_capacity(count);
    for file in files {
        match download_one(&file, directory).await {
            Ok(path) => saved.push(path),
            Err(error) if count == 1 => return Err(error),
            Err(error) => anyhow::bail!(
                "Downloaded {} of {count} items. Couldn’t save “{}”. {error}",
                saved.len(),
                file.name()
            ),
        }
    }
    Ok(saved)
}

async fn download_one(file: &WorkspaceFile, directory: &Path) -> Result<PathBuf> {
    let staged = Staged::fetch(file, directory).await?;
    let file = file.clone();
    spawn_blocking(move || staged.place(&file)).await?
}

pub(super) struct Staged {
    directory: TempDir,
    path: PathBuf,
}

impl Staged {
    pub(super) fn create(parent: &Path, name: &str, folder: bool) -> Result<(Self, File)> {
        ensure!(parent.is_absolute(), "Choose a download location.");
        ensure!(
            download_name::is_portable_component(name),
            "Invalid source name."
        );
        let mut builder = tempfile::Builder::new();
        builder.prefix(".codevisor-download-");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(std::fs::Permissions::from_mode(0o700));
        }
        let directory = builder.tempdir_in(parent).context(UNAVAILABLE)?;
        let path = directory.path().join(name);
        let output = if folder {
            tempfile::tempfile_in(directory.path())?
        } else {
            File::create_new(&path)?
        };
        Ok((Self { directory, path }, output))
    }

    pub(super) async fn fetch(file: &WorkspaceFile, parent: &Path) -> Result<Self> {
        Ok(Self::fetch_bounded(file, parent, MAX_BYTES).await?.0)
    }

    pub(super) async fn fetch_bounded(
        file: &WorkspaceFile,
        parent: &Path,
        limit: u64,
    ) -> Result<(Self, u64)> {
        ensure!(file.available(), "The source is no longer available.");
        let limit = limit.min(MAX_BYTES);
        let name = file.name().to_owned();
        let folder = file.is_directory();
        let parent = parent.to_owned();
        let (item, mut output) =
            spawn_blocking(move || Self::create(&parent, &name, folder)).await??;
        let writer = tokio::fs::File::from_std(output.try_clone()?);
        let bytes = tokio::time::timeout(Duration::from_secs(180), file.write_to(writer, limit))
            .await
            .context("The download timed out.")??;
        if folder {
            let name = file.name().to_owned();
            spawn_blocking(move || {
                output.rewind()?;
                clipboard::extract_folder(
                    output,
                    item.directory.path(),
                    &name,
                    MAX_ENTRIES,
                    limit,
                )?;
                Ok((item, bytes))
            })
            .await?
        } else {
            Ok((item, bytes))
        }
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    fn place(self, file: &WorkspaceFile) -> Result<PathBuf> {
        ensure!(file.available(), "The source is no longer available.");
        let parent = self
            .directory
            .path()
            .parent()
            .context("Missing download folder.")?;
        let path = TempPath::try_from_path(&self.path)?;
        transfer::place_item(path, parent, file.name(), file.is_directory())
    }
}
