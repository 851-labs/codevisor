use super::{
    Database, Drafts,
    paths::{Kind, canonical_id, check_parent, move_to_backup, sync_directory},
};
use anyhow::{Context, Result, ensure};
use desktop_chat::staging::StagedFile;
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

pub(super) fn released_files<'a>(
    prior: impl Iterator<Item = &'a StagedFile>,
    current: impl Iterator<Item = &'a StagedFile>,
) -> Vec<StagedFile> {
    let mut prior = prior.peekable();
    if prior.peek().is_none() {
        return Vec::new();
    }
    let retained = current.map(|file| file.id).collect::<BTreeSet<_>>();
    prior
        .filter(|file| !retained.contains(&file.id))
        .cloned()
        .collect()
}

fn referenced_ids(data: &Database) -> impl Iterator<Item = Uuid> + '_ {
    data.values().flat_map(|machine| {
        let pending = machine.pending.values().flatten().map(|slot| &slot.draft);
        let launchers = machine
            .home
            .iter()
            .chain(machine.panes.values())
            .chain(pending)
            .flat_map(|draft| draft.staged_files());
        let drafts = machine
            .chats
            .values()
            .flat_map(|draft| draft.staged_files());
        let sent = machine
            .outboxes
            .values()
            .flat_map(|chats| chats.values())
            .flat_map(|outbox| outbox.staged_files());
        launchers.chain(drafts).chain(sent).map(|file| file.id)
    })
}

pub(crate) fn attachment_scope(installation: &str, session: &str) -> String {
    format!("{installation}\0{session}")
}

impl Drafts {
    pub(crate) fn attachment_store(&self, scope: String) -> desktop_chat::AttachmentStore {
        let guard = self.clone();
        let previews = self.clone();
        desktop_chat::AttachmentStore::new(
            scope,
            self.attachments.clone(),
            move || guard.verify_attachments(),
            move |file| previews.preview_file(file),
        )
    }

    pub(crate) fn verify_attachments(&self) -> Result<()> {
        self.profile.checked()?;
        ensure!(
            self.pending.borrow().generation == self.generation,
            "The desktop profile was reset."
        );
        Ok(())
    }

    pub(crate) fn may_discard_attachment(&self, id: Uuid) -> bool {
        if self.profile.checked().is_err() {
            return false;
        }
        let state = self.pending.borrow();
        state.generation == self.generation && !referenced_ids(&state.data).any(|other| other == id)
    }
}

pub(super) struct Attachments {
    directory: PathBuf,
    folders: Vec<StagedFolder>,
}

impl Attachments {
    pub fn read(directory: PathBuf) -> Result<Self> {
        Self::scan(directory, &BTreeSet::new())
    }

    pub fn unreferenced(directory: PathBuf, data: &Database) -> Result<Self> {
        let referenced = referenced_ids(data).collect();
        Self::scan(directory, &referenced)
    }

    fn scan(directory: PathBuf, referenced: &BTreeSet<Uuid>) -> Result<Self> {
        let mut folders = Vec::new();
        match Kind::at(&directory)? {
            Kind::Missing => return Ok(Self { directory, folders }),
            Kind::Directory => (),
            _ => anyhow::bail!("Unexpected draft attachments directory"),
        }
        for entry in fs::read_dir(&directory)? {
            let entry = entry?;
            if let Some(id) = entry.file_name().to_str().and_then(canonical_id)
                && !referenced.contains(&id)
                && let Some(folder) = StagedFolder::read(entry.path())?
            {
                folders.push(folder);
            }
        }
        Ok(Self { directory, folders })
    }

    pub fn is_empty(&self) -> bool {
        self.folders.is_empty()
    }

    pub fn preserve(self, backup: &Path) -> Result<()> {
        match Kind::at(backup)? {
            Kind::Missing if self.is_empty() => return remove_if_empty(&self.directory),
            Kind::Missing => {
                fs::create_dir(backup)?;
                sync_directory(backup.parent().context("Missing draft profile directory")?)?;
            }
            Kind::Directory => (),
            _ => anyhow::bail!("Unexpected draft attachment backup"),
        }
        for folder in self.folders {
            let name = folder
                .directory
                .file_name()
                .context("Missing attachment ID")?;
            move_to_backup(&folder.directory, Kind::Directory, &backup.join(name))?;
        }
        sync_directory(backup)?;
        if Kind::at(&self.directory)? == Kind::Directory {
            sync_directory(&self.directory)?;
        }
        remove_if_empty(&self.directory)
    }

    pub fn remove_orphans(self) {
        for folder in self.folders {
            let _ = folder.remove();
        }
    }

    pub fn clear(self) -> Result<()> {
        for folder in self.folders {
            folder.remove()?;
        }
        remove_if_empty(&self.directory)
    }
}

struct StagedFolder {
    directory: PathBuf,
    file: Option<PathBuf>,
}

impl StagedFolder {
    fn read(directory: PathBuf) -> Result<Option<Self>> {
        if Kind::at(&directory)? != Kind::Directory {
            return Ok(None);
        }
        let mut entries = fs::read_dir(&directory)?;
        let file = entries.next().transpose()?.map(|entry| entry.path());
        if entries.next().transpose()?.is_some() {
            return Ok(None);
        }
        if let Some(path) = &file
            && Kind::at(path)? != Kind::File
        {
            return Ok(None);
        }
        Ok(Some(Self { directory, file }))
    }

    fn remove(self) -> Result<()> {
        check_parent(&self.directory)?;
        ensure!(
            Kind::at(&self.directory)? == Kind::Directory,
            "Draft attachment has changed"
        );
        if let Some(path) = self.file {
            ensure!(
                Kind::at(&path)? == Kind::File,
                "Draft attachment has changed"
            );
            fs::remove_file(path)?;
        }
        fs::remove_dir(self.directory)?;
        Ok(())
    }
}

fn remove_if_empty(directory: &Path) -> Result<()> {
    if Kind::at(directory)? == Kind::Directory
        && fs::read_dir(directory)?.next().transpose()?.is_none()
    {
        fs::remove_dir(directory)?;
    }
    Ok(())
}
