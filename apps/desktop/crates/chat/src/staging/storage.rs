use super::{StagedFile, access::Directory, validate_name};
use anyhow::{Context, Result, ensure};
use std::{fs::File, path::Path, sync::Arc};

const ATTACHMENTS: &str = "attachments";

pub(super) struct Root {
    profile: Directory,
    directory: Directory,
}

impl Root {
    pub fn open(path: &Path, create: bool) -> Result<Arc<Self>> {
        ensure!(
            path.file_name().is_some_and(|name| name == ATTACHMENTS),
            "Invalid attachment directory."
        );
        let profile = Directory::open(path.parent().context("Missing attachment profile.")?)?;
        let directory = if create {
            profile.create_child(ATTACHMENTS, false)?
        } else {
            profile.child(ATTACHMENTS)?
        };
        profile.check()?;
        Ok(Arc::new(Self { profile, directory }))
    }

    fn check(&self) -> Result<()> {
        self.profile.check()?;
        self.directory.check()
    }
}

pub(super) struct Attachment {
    root: Arc<Root>,
    folder: Directory,
    pub staged: StagedFile,
    pub file: File,
}

impl Attachment {
    pub fn open(directory: &Path, staged: StagedFile) -> Result<Self> {
        validate_name(&staged.name)?;
        let root = Root::open(directory, false)?;
        let folder = root.directory.child(&staged.id.to_string())?;
        folder.check_contents(&staged.name)?;
        let file = folder.open_file(&staged.name)?;
        root.check()?;
        Ok(Self {
            root,
            folder,
            staged,
            file,
        })
    }

    pub fn create(root: Arc<Root>, staged: StagedFile) -> Result<Self> {
        validate_name(&staged.name)?;
        root.check()?;
        let folder = root.directory.create_child(&staged.id.to_string(), true)?;
        let file = match folder.create_file(&staged.name) {
            Ok(file) => file,
            Err(error) => {
                let _ = root.directory.remove_empty_child(folder);
                return Err(error);
            }
        };
        Ok(Self {
            root,
            folder,
            staged,
            file,
        })
    }

    #[cfg(test)]
    pub fn path(&self) -> std::path::PathBuf {
        self.folder.path.join(&self.staged.name)
    }

    pub fn check(&self) -> Result<()> {
        self.root.check()?;
        self.folder.check_contents(&self.staged.name)?;
        self.folder.check_file(&self.file, &self.staged.name)?;
        Ok(())
    }

    pub fn remove(self) -> Result<()> {
        self.root.check()?;
        self.folder.remove_file(self.file, &self.staged.name)?;
        self.root.directory.remove_empty_child(self.folder)
    }
}
