use crate::paths;
use anyhow::{Context, Result, ensure};
use desktop_core::{download_name, profile_path::Kind};
use std::{
    fs::{self, File, Metadata, OpenOptions},
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(PartialEq, Eq)]
struct Identity {
    #[cfg(unix)]
    device: u64,
    #[cfg(unix)]
    inode: u64,
    #[cfg(not(unix))]
    created: SystemTime,
}

impl Identity {
    fn of(info: &Metadata) -> Result<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Ok(Self {
            #[cfg(unix)]
            device: info.dev(),
            #[cfg(unix)]
            inode: info.ino(),
            #[cfg(not(unix))]
            created: info.created()?,
        })
    }
}

pub(super) struct Item {
    path: PathBuf,
    pub(super) parent: Option<usize>,
    identity: Identity,
    file: Option<(u64, SystemTime)>,
}

impl Item {
    fn read(path: PathBuf, parent: Option<usize>, windows: bool) -> Result<Self> {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .context("Invalid file name.")?;
        ensure!(
            paths::valid_leaf(name) && (!windows || download_name::is_portable_component(name)),
            "Unsupported name: {name}"
        );
        let info = path
            .symlink_metadata()
            .with_context(|| format!("Couldn’t find “{name}”."))?;
        let file = match Kind::of(&info) {
            Kind::Directory => None,
            Kind::File => Some((info.len(), info.modified()?)),
            _ => anyhow::bail!("Can’t upload a link or special file: {name}"),
        };
        Ok(Self {
            path,
            parent,
            file,
            identity: Identity::of(&info)?,
        })
    }

    pub(super) fn name(&self) -> &str {
        self.path
            .file_name()
            .and_then(|s| s.to_str())
            .expect("validated upload name")
    }

    pub(super) fn folder(&self) -> bool {
        self.file.is_none()
    }

    fn matches(&self, info: &Metadata) -> Result<bool> {
        let same = match self.file {
            None => Kind::of(info) == Kind::Directory,
            Some((size, time)) => {
                Kind::of(info) == Kind::File && info.len() == size && info.modified()? == time
            }
        };
        Ok(same && self.identity == Identity::of(info)?)
    }

    pub(super) fn verify(&self) -> Result<()> {
        ensure!(
            self.path.canonicalize()? == self.path
                && self.matches(&self.path.symlink_metadata()?)?,
            "“{}” changed during upload. Choose it again.",
            self.name()
        );
        Ok(())
    }

    pub(super) fn open(&self) -> Result<File> {
        ensure!(!self.folder(), "Choose a regular file.");
        self.verify()?;
        let mut options = OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        }
        let file = options.open(&self.path)?;
        ensure!(
            self.matches(&file.metadata()?)?,
            "“{}” changed during upload. Choose it again.",
            self.name()
        );
        Ok(file)
    }
}

fn selected(path: &Path) -> Result<PathBuf> {
    ensure!(path.is_absolute(), "Choose an absolute path.");
    let name = path.file_name().context("Choose a file or folder.")?;
    let parent = path
        .parent()
        .context("Choose a file or folder.")?
        .canonicalize()?;
    Ok(parent.join(name))
}

pub(super) fn scan(files: Vec<PathBuf>, windows: bool) -> Result<Vec<Item>> {
    ensure!(!files.is_empty(), "Choose files to upload.");
    let mut items: Vec<Item> = Vec::new();
    let mut pending = files
        .into_iter()
        .rev()
        .map(|path| (path, None))
        .collect::<Vec<_>>();
    while let Some((path, parent)) = pending.pop() {
        let path = if parent.is_none() {
            selected(&path)?
        } else {
            path
        };
        let item = Item::read(path, parent, windows)?;
        if item.folder() {
            item.verify()?;
            #[cfg(unix)]
            {
                let mut ancestor = parent;
                while let Some(index) = ancestor {
                    ensure!(
                        items[index].identity != item.identity,
                        "The selected folder contains itself."
                    );
                    ancestor = items[index].parent;
                }
            }
            let mut children = fs::read_dir(&item.path)?
                .map(|entry| entry.map(|e| e.path()))
                .collect::<std::io::Result<Vec<_>>>()?;
            item.verify()?;
            children.sort_unstable();
            let id = Some(items.len());
            pending.extend(children.into_iter().rev().map(|child| (child, id)));
        } else if item.parent.is_some() && item.name() == ".DS_Store" {
            continue;
        }
        items.push(item);
    }
    Ok(items)
}
