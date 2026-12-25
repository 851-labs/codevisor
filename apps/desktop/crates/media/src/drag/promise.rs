use crate::workspace::Staged;
use anyhow::{Context as _, Result, ensure};
use desktop_core::{WorkspaceFile, download_name};
use std::{
    ffi::{CString, c_char},
    os::unix::ffi::OsStrExt,
    path::{Component, Path},
};
use tokio::runtime::Handle;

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
        let staged = self.runtime.block_on(Staged::fetch(&self.file, parent))?;
        ensure!(self.file.available(), "The source is no longer available.");
        publish(staged.path(), target)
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
