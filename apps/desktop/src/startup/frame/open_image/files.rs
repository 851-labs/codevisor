use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::Pane;
use desktop_inspector::preview::check_frame_image;
use std::{fs::Metadata, os::unix::fs::MetadataExt, path::Path, time::SystemTime};

#[derive(PartialEq, Eq)]
pub(super) struct Siblings {
    anchor: FileVersion,
    image: LocalImage,
}

#[derive(PartialEq, Eq)]
pub(super) struct LocalImage {
    root: Identity,
    directory: Identity,
    file: FileVersion,
}

#[derive(PartialEq, Eq)]
struct Identity {
    device: u64,
    inode: u64,
}

#[derive(PartialEq, Eq)]
struct FileVersion {
    identity: Identity,
    bytes: u64,
    modified: SystemTime,
    changed: (i64, i64),
}

impl LocalImage {
    pub(super) fn open(root: &str, image: &Pane) -> Result<Self> {
        let root = Path::new(root);
        let image = file_path(image)?;
        let parent = image.parent().context("Missing image directory.")?;
        ensure!(
            root.is_absolute() && root.parent().is_some() && parent.starts_with(root),
            "The image must be inside the local checkout."
        );
        let root = directory(root)?;
        let directory = directory(parent)?;
        let name = image
            .file_name()
            .and_then(|name| name.to_str())
            .context("Missing image basename.")?;
        let file = version(image)?;
        check_frame_image(name, file.bytes)?;
        Ok(Self {
            root,
            directory,
            file,
        })
    }
}

impl Siblings {
    pub(super) fn open(root: &str, anchor: &Pane, image: &Pane) -> Result<Self> {
        let anchor = file_path(anchor)?;
        ensure!(
            anchor.parent() == file_path(image)?.parent(),
            "The image must be beside the file in its checkout."
        );
        let image = LocalImage::open(root, image)?;
        let anchor = version(anchor)?;
        ensure!(
            image.file.identity != anchor.identity,
            "Choose an image without an existing file tab."
        );
        Ok(Self { anchor, image })
    }

    pub(super) fn verify(&self, root: &str, anchor: &Pane, image: &Pane) -> Result<()> {
        ensure!(
            Self::open(root, anchor, image)? == *self,
            "The checkout, anchor file or image changed during capture."
        );
        Ok(())
    }
}

fn file_path(pane: &Pane) -> Result<&Path> {
    pane.resource_id
        .as_deref()
        .map(Path::new)
        .context("Missing worktree file path.")
}

fn directory(path: &Path) -> Result<Identity> {
    let meta = checked_metadata(path)?;
    ensure!(meta.is_dir(), "Expected a local directory.");
    Ok(identity(&meta))
}

fn version(path: &Path) -> Result<FileVersion> {
    let meta = checked_metadata(path)?;
    ensure!(
        meta.is_file() && meta.nlink() == 1,
        "Expected a regular file with one link."
    );
    Ok(FileVersion {
        identity: identity(&meta),
        bytes: meta.len(),
        modified: meta.modified()?,
        changed: (meta.ctime(), meta.ctime_nsec()),
    })
}

fn checked_metadata(path: &Path) -> Result<Metadata> {
    let meta = path
        .symlink_metadata()
        .context("Missing worktree file or directory.")?;
    ensure!(
        !meta.is_symlink() && path.canonicalize()?.as_os_str() == path.as_os_str(),
        "Expected a canonical worktree path without aliases or symlinks."
    );
    Ok(meta)
}

fn identity(meta: &Metadata) -> Identity {
    Identity {
        device: meta.dev(),
        inode: meta.ino(),
    }
}
