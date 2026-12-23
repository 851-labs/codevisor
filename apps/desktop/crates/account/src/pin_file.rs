use std::{
    fs::{self, File, OpenOptions},
    io::ErrorKind,
    path::{Path, PathBuf},
};

pub(crate) struct PinFile {
    _lock: File,
    pub path: PathBuf,
}

impl PinFile {
    pub(crate) fn lock(dir: &Path) -> anyhow::Result<Self> {
        fs::create_dir_all(dir)?;
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(dir.join("machine-pins.lock"))?;
        lock.lock()?;
        Ok(Self {
            _lock: lock,
            path: dir.join("machine-pins.json"),
        })
    }
}

/// Called only on full local reset. Signing out retains approved machine keys.
pub fn clear_machine_trust(dir: &Path) -> anyhow::Result<()> {
    let file = PinFile::lock(dir)?;
    match fs::remove_file(&file.path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}
