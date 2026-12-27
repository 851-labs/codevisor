use super::{
    DeviceFile, MAX_BYTES, Source, StagedFile,
    access::Directory,
    storage::{Attachment, Root},
    validate_name,
};
use anyhow::{Context, Result, ensure};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, Weak},
};
use uuid::Uuid;

const COPY_BUFFER: usize = 64 * 1024;

#[cfg(test)]
mod workspace_tests;

pub struct PendingFiles {
    entries: Vec<Attachment>,
}

#[derive(Default)]
pub(crate) struct PreviewLeases {
    current: Option<Arc<Batch>>,
    active: Vec<Weak<Batch>>,
}

struct Batch {
    pending: Mutex<Option<Arc<PendingFiles>>>,
}

impl Batch {
    fn new(files: PendingFiles) -> Self {
        Self {
            pending: Mutex::new(Some(Arc::new(files))),
        }
    }

    fn files(&self) -> MutexGuard<'_, Option<Arc<PendingFiles>>> {
        self.pending
            .lock()
            .unwrap_or_else(|error| error.into_inner())
    }

    fn check(&self, staged: &StagedFile) -> Result<()> {
        let files = self.files().clone().context("This upload was cancelled.")?;
        let entry = files
            .entries
            .iter()
            .find(|entry| &entry.staged == staged)
            .with_context(|| staged.reattach_message())?;
        entry.check().with_context(|| staged.reattach_message())?;
        ensure!(self.files().is_some(), "This upload was cancelled.");
        Ok(())
    }
}

impl PreviewLeases {
    pub(crate) fn stage(&mut self, files: PendingFiles) {
        let batch = Arc::new(Batch::new(files));
        self.active.retain(|lease| lease.strong_count() != 0);
        self.active.push(Arc::downgrade(&batch));
        self.current = Some(batch);
    }

    pub(crate) fn release(&mut self) {
        self.current = None;
    }

    pub(crate) fn revoke(&mut self) {
        self.release();
        for batch in self.active.drain(..).filter_map(|lease| lease.upgrade()) {
            let files = batch.files().take();
            drop(files);
        }
    }

    pub(crate) fn checked_device(
        &self,
        directory: &Path,
        file: &StagedFile,
        verify: impl Fn() -> Result<()> + Send + Sync + 'static,
    ) -> Option<DeviceFile> {
        let batch = self.current.clone()?;
        file.preview_device(directory, verify, move |opened| batch.check(opened))
    }
}

pub async fn prepare(directory: PathBuf, sources: Vec<Source>) -> Result<PendingFiles> {
    let active = Arc::new(());
    let owner = Arc::downgrade(&active);
    let (pending, downloads) = tokio::task::spawn_blocking(move || {
        check_active(&owner)?;
        let root = Root::open(&directory, true)?;
        let mut pending = PendingFiles {
            entries: Vec::new(),
        };
        let mut downloads = Vec::new();
        for source in sources {
            check_active(&owner)?;
            let index = pending.entries.len();
            if let Some(file) = pending.add(&root, source, &owner)? {
                downloads.push((index, file));
            }
        }
        Ok::<_, anyhow::Error>((pending, downloads))
    })
    .await??;
    for (index, file) in downloads {
        let entry = &pending.entries[index];
        entry.check()?;
        let output = tokio::fs::File::from_std(entry.file.try_clone()?);
        file.write_to(output, MAX_BYTES).await?;
        entry.check()?;
    }
    Ok(pending)
}

impl PendingFiles {
    pub fn files(&self) -> Result<Vec<StagedFile>> {
        self.entries
            .iter()
            .map(|entry| {
                entry.check()?;
                Ok(entry.staged.clone())
            })
            .collect()
    }

    pub fn keep(mut self) {
        self.entries.clear();
    }

    fn add(
        &mut self,
        root: &Arc<Root>,
        source: Source,
        owner: &Weak<()>,
    ) -> Result<Option<desktop_core::WorkspaceFile>> {
        match source {
            Source::Workspace(file) => {
                file.attachable()?;
                self.reserve(root, file.name().to_owned())?;
                return Ok(Some(file));
            }
            Source::File(path) => {
                let name = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .context("Choose a file to attach.")?;
                validate_name(name)?;
                let folder = Directory::source(path.parent().context("Choose a file to attach.")?)?;
                let file = folder.open_file(name)?;
                let size = file.metadata()?.len();
                self.copy(root, name.to_owned(), &file, size, owner)?;
                ensure!(
                    folder.check_file(&file, name)?.len() == size,
                    "The chosen file changed."
                );
            }
            Source::NamedImage(name, image) => {
                validate_name(&name)?;
                self.copy(
                    root,
                    name,
                    &image.bytes[..],
                    image.bytes.len() as u64,
                    owner,
                )?;
            }
            Source::Image(image) => {
                let name = format!("Pasted Image.{}", image.format.extension());
                self.copy(
                    root,
                    name,
                    &image.bytes[..],
                    image.bytes.len() as u64,
                    owner,
                )?;
            }
        }
        Ok(None)
    }

    fn reserve(&mut self, root: &Arc<Root>, name: String) -> Result<&Attachment> {
        let staged = StagedFile {
            id: Uuid::new_v4(),
            name,
        };
        self.entries.push(Attachment::create(root.clone(), staged)?);
        Ok(self.entries.last().unwrap())
    }

    fn copy(
        &mut self,
        root: &Arc<Root>,
        name: String,
        mut source: impl Read,
        size: u64,
        owner: &Weak<()>,
    ) -> Result<()> {
        ensure!(size <= MAX_BYTES, "Choose a file smaller than 500 MB.");
        let entry = self.reserve(root, name)?;
        entry.check()?;

        let mut buffer = vec![0; COPY_BUFFER];
        let mut remaining = size;
        loop {
            check_active(owner)?;
            let count = source.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            remaining = remaining
                .checked_sub(count as u64)
                .context("The chosen file changed.")?;
            (&entry.file).write_all(&buffer[..count])?;
        }
        ensure!(remaining == 0, "The chosen file changed.");
        entry.check()
    }
}

fn check_active(owner: &Weak<()>) -> Result<()> {
    ensure!(
        owner.strong_count() != 0,
        "Attachment staging was cancelled."
    );
    Ok(())
}

impl Drop for PendingFiles {
    fn drop(&mut self) {
        for entry in self.entries.drain(..) {
            let _ = entry.remove();
        }
    }
}
