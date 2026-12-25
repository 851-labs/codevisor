use crate::clipboard;
use anyhow::{Context as _, Result, ensure};
use desktop_core::{WorkspaceFile, download_name};
use std::{
    ffi::{CString, c_char},
    fs::{self, File},
    io::Seek,
    os::unix::{ffi::OsStrExt, fs::PermissionsExt},
    path::{Component, Path},
    time::Duration,
};
use tokio::runtime::Handle;

const MAX_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ENTRIES: usize = 10_000;

pub(super) struct Promise {
    file: WorkspaceFile,
    runtime: Handle,
}

impl Promise {
    pub(super) fn new(file: WorkspaceFile, runtime: Handle) -> Self {
        Self { file, runtime }
    }

    pub(super) fn deliver(&self, target: &Path) -> Result<()> {
        let parent = destination(target)?;
        ensure!(self.file.available(), "The source is no longer available.");
        let stage = tempfile::Builder::new()
            .prefix(".codevisor-drop-")
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in(parent)?;
        let name = self.file.name();
        ensure!(
            download_name::is_portable_component(name),
            "Invalid source name."
        );
        let output = stage.path().join(name);
        if self.file.is_directory() {
            let mut archive = tempfile::tempfile_in(stage.path())?;
            self.download(&archive)?;
            archive.rewind()?;
            clipboard::extract_folder(archive, stage.path(), name, MAX_ENTRIES, MAX_BYTES)?;
        } else {
            let file = File::create_new(&output)?;
            self.download(&file)?;
        }
        ensure!(self.file.available(), "The source is no longer available.");
        publish(&output, target)
    }

    fn download(&self, file: &File) -> Result<()> {
        let output = tokio::fs::File::from_std(file.try_clone()?);
        self.runtime.block_on(async {
            tokio::time::timeout(
                Duration::from_secs(180),
                self.file.write_to(output, MAX_BYTES),
            )
            .await?
        })
    }
}

pub(super) fn destination(target: &Path) -> Result<&Path> {
    ensure!(
        target.is_absolute()
            && !target
                .components()
                .any(|part| matches!(part, Component::ParentDir))
            && target
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(download_name::is_portable_component),
        "Invalid file destination."
    );
    ensure!(
        matches!(target.symlink_metadata(), Err(error) if error.kind() == std::io::ErrorKind::NotFound),
        "The destination is already occupied."
    );
    target.parent().context("Missing destination folder.")
}

pub(super) fn publish(staged: &Path, target: &Path) -> Result<()> {
    let source = CString::new(staged.as_os_str().as_bytes())?;
    let destination = CString::new(target.as_os_str().as_bytes())?;
    ensure!(
        unsafe { cv_workspace_publish(source.as_ptr(), destination.as_ptr()) },
        "Could not place the file at the destination."
    );
    Ok(())
}

unsafe extern "C" {
    fn cv_workspace_publish(source: *const c_char, destination: *const c_char) -> bool;
}
