use super::{
    MAX_BYTES, Source, StagedFile,
    access::Directory,
    storage::{Attachment, Root},
    validate_name,
};
use anyhow::{Context, Result, ensure};
use std::{
    io::{Read, Write},
    path::PathBuf,
    sync::{Arc, Weak},
};
use uuid::Uuid;

const COPY_BUFFER: usize = 64 * 1024;

pub struct PendingFiles {
    entries: Vec<Attachment>,
}

pub async fn prepare(directory: PathBuf, sources: Vec<Source>) -> Result<PendingFiles> {
    let active = Arc::new(());
    let owner = Arc::downgrade(&active);
    tokio::task::spawn_blocking(move || {
        check_active(&owner)?;
        let root = Root::open(&directory, true)?;
        let mut pending = PendingFiles {
            entries: Vec::new(),
        };
        for source in sources {
            check_active(&owner)?;
            pending.add(&root, source, &owner)?;
        }
        Ok(pending)
    })
    .await?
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

    fn add(&mut self, root: &Arc<Root>, source: Source, owner: &Weak<()>) -> Result<()> {
        match source {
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
            Source::Annotation(name, image) => {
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
        Ok(())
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
        let staged = StagedFile {
            id: Uuid::new_v4(),
            name,
        };
        let entry = Attachment::create(root.clone(), staged)?;
        self.entries.push(entry);
        let entry = self.entries.last().unwrap();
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
