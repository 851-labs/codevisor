#[cfg(not(any(target_os = "macos", target_os = "linux")))]
mod portable;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod unix;

use super::{MAX_BYTES, validate_name};
use anyhow::{Context, Result, ensure};
use desktop_core::profile_path::{Kind, profile_directory};
use std::{
    fs::{self, File, Metadata},
    io::ErrorKind,
    path::{Path, PathBuf},
};

const CHANGED: &str = "Attachment storage has changed.";

pub(super) struct Directory {
    pub path: PathBuf,
    handle: File,
}

impl Directory {
    pub fn open(path: &Path) -> Result<Self> {
        let path = profile_directory(path)?;
        let handle = Self::open_directory(&path)?;
        Self::checked(path, handle)
    }

    pub fn source(path: &Path) -> Result<Self> {
        if path.is_absolute() && path.parent().is_none() {
            return Self::checked(path.to_owned(), Self::open_directory(path)?);
        }
        #[cfg(target_os = "macos")]
        if matches!(path.to_str(), Some("/tmp" | "/var"))
            && let Ok(link) = fs::read_link(path)
        {
            let target = Path::new("/private").join(path.file_name().context(CHANGED)?);
            ensure!(Path::new("/").join(link) == target, CHANGED);
            return Self::open(&target);
        }
        Self::open(path)
    }

    fn checked(path: PathBuf, handle: File) -> Result<Self> {
        let directory = Self { path, handle };
        directory.check()?;
        Ok(directory)
    }

    pub fn check(&self) -> Result<()> {
        if self.path.parent().is_some() {
            ensure!(profile_directory(&self.path)? == self.path, CHANGED);
        }
        verify(&self.handle, &self.path, Kind::Directory)?;
        Ok(())
    }

    pub fn child(&self, name: &str) -> Result<Self> {
        validate_name(name)?;
        self.check()?;
        let path = self.path.join(name);
        ensure!(Kind::at(&path)? == Kind::Directory, CHANGED);
        Self::checked(path, self.open_child(name)?)
    }

    pub fn create_child(&self, name: &str, exclusive: bool) -> Result<Self> {
        validate_name(name)?;
        self.check()?;
        match self.mkdir(name) {
            Ok(()) => (),
            Err(error) if !exclusive && error.kind() == ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error.into()),
        }
        self.child(name)
    }

    pub fn open_file(&self, name: &str) -> Result<File> {
        validate_name(name)?;
        self.check()?;
        let path = self.path.join(name);
        let before = path.symlink_metadata()?;
        ensure!(Kind::of(&before) == Kind::File, "Choose a regular file.");
        let file = self.open_leaf(name, false)?;
        let opened = self.check_file(&file, name)?;
        #[cfg(unix)]
        check_identity(&before, &opened)?;
        #[cfg(not(unix))]
        ensure!(before.len() == opened.len(), CHANGED);
        Ok(file)
    }

    pub fn create_file(&self, name: &str) -> Result<File> {
        validate_name(name)?;
        self.check()?;
        Ok(self.open_leaf(name, true)?)
    }

    pub fn check_file(&self, file: &File, name: &str) -> Result<Metadata> {
        self.check()?;
        let metadata = verify(file, &self.path.join(name), Kind::File)?;
        ensure!(
            metadata.len() <= MAX_BYTES,
            "Choose a file smaller than 500 MB."
        );
        Ok(metadata)
    }

    pub fn check_contents(&self, name: &str) -> Result<()> {
        self.check()?;
        let mut entries = fs::read_dir(&self.path)?;
        let entry = entries.next().context(CHANGED)??;
        ensure!(
            entry.file_name() == name && entries.next().is_none(),
            CHANGED
        );
        Ok(())
    }

    pub fn remove_file(&self, file: File, name: &str) -> Result<()> {
        self.check_file(&file, name)?;
        self.unlink(name, false)?;
        Ok(())
    }

    pub fn remove_empty_child(&self, child: Self) -> Result<()> {
        self.check()?;
        child.check()?;
        let name = child
            .path
            .file_name()
            .and_then(|n| n.to_str())
            .context(CHANGED)?;
        ensure!(child.path.parent() == Some(self.path.as_path()), CHANGED);
        #[cfg(windows)]
        drop(child.handle);
        self.unlink(name, true)?;
        Ok(())
    }
}

fn verify(file: &File, path: &Path, kind: Kind) -> Result<Metadata> {
    let opened = file.metadata()?;
    let current = path.symlink_metadata()?;
    ensure!(
        Kind::of(&opened) == kind && Kind::of(&current) == kind,
        CHANGED
    );
    #[cfg(unix)]
    check_identity(&opened, &current)?;
    #[cfg(not(unix))]
    {
        use same_file::Handle;
        ensure!(
            Handle::from_file(file.try_clone()?)? == Handle::from_path(path)?,
            CHANGED
        );
        #[cfg(windows)]
        if kind == Kind::File {
            ensure!(portable::single_link(file)?, CHANGED);
        }
    }
    Ok(opened)
}

#[cfg(unix)]
fn check_identity(before: &Metadata, after: &Metadata) -> Result<()> {
    use std::os::unix::fs::MetadataExt;
    ensure!(
        before.dev() == after.dev() && before.ino() == after.ino(),
        CHANGED
    );
    if before.is_file() {
        ensure!(before.nlink() == 1 && after.nlink() == 1, CHANGED);
    }
    Ok(())
}
