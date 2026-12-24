use super::{DATABASE, Database};
use crate::profile;
use anyhow::{Context, Result, ensure};
use std::{fs, io::Read, path::Path};
use uuid::Uuid;

pub(super) use desktop_core::profile_path::{Kind, profile_directory};

pub(super) fn canonical_id(name: &str) -> Option<Uuid> {
    Uuid::parse_str(name)
        .ok()
        .filter(|id| id.to_string() == name)
}

pub(super) fn read_database(path: &Path) -> Result<Vec<u8>> {
    let mut bytes = Vec::new();
    open(path, Kind::File)?.read_to_end(&mut bytes)?;
    Ok(bytes)
}

pub(super) fn write_database(data: &Database, root: &Path) -> Result<()> {
    let path = profile_directory(root)?.join(DATABASE);
    ensure!(
        matches!(Kind::at(&path)?, Kind::Missing | Kind::File),
        "Unexpected composer drafts file"
    );
    profile::write(data, &path)
}

pub(super) fn sync_directory(directory: &Path) -> Result<()> {
    #[cfg(unix)]
    open(directory, Kind::Directory)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = directory;
    Ok(())
}

pub(super) fn move_to_backup(source: &Path, kind: Kind, destination: &Path) -> Result<()> {
    check_parent(source)?;
    check_parent(destination)?;
    ensure!(Kind::at(source)? == kind, "Draft storage has changed");
    ensure!(
        Kind::at(destination)? == Kind::Missing,
        "Draft backup already exists"
    );
    fs::rename(source, destination)?;
    Ok(())
}

pub(super) fn check_parent(path: &Path) -> Result<()> {
    let parent = path.parent().context("Missing draft storage directory")?;
    ensure!(
        Kind::at(parent)? == Kind::Directory,
        "Draft storage directory has changed"
    );
    Ok(())
}

fn open(path: &Path, expected: Kind) -> Result<fs::File> {
    let mut options = fs::File::options();
    options.read(true);
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        const O_NOFOLLOW: i32 = 0x100;
        const O_NONBLOCK: i32 = 0x04;
        options.custom_flags(O_NOFOLLOW | O_NONBLOCK);
    }
    #[cfg(all(
        target_os = "linux",
        any(
            target_arch = "x86_64",
            target_arch = "x86",
            target_arch = "riscv64",
            target_arch = "arm",
            target_arch = "aarch64"
        )
    ))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        const O_NOFOLLOW: i32 = if cfg!(any(target_arch = "arm", target_arch = "aarch64")) {
            0x8000
        } else {
            0x20000
        };
        const O_NONBLOCK: i32 = 0x800;
        options.custom_flags(O_NOFOLLOW | O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = options.open(path)?;
    ensure!(
        Kind::of(&file.metadata()?) == expected,
        "Draft storage has changed"
    );
    Ok(file)
}
