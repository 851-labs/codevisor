use super::{BrowserProfile, MAX_RECORD_BYTES, Record, read_bounded, validate};
use std::{collections::BTreeSet, fs, io, path::Path};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Registry {
    pub(super) registered: BTreeSet<String>,
    unbound: BTreeSet<String>,
}

enum Identity {
    Verified(Record),
    Unbound,
}

pub(super) fn check_profile(directory: &Path, profile: &BrowserProfile) -> io::Result<()> {
    let root = directory.parent().ok_or_else(invalid_identity)?;
    if !profile.is_bound_to(root) {
        return Err(invalid_identity());
    }
    Ok(())
}

pub(super) fn verified(directory: &Path, key: &str) -> io::Result<Record> {
    match identity(directory, key)? {
        Identity::Verified(record) => Ok(record),
        Identity::Unbound => Err(invalid_identity()),
    }
}

impl Registry {
    pub(super) fn collect(&mut self, directory: &Path) -> io::Result<()> {
        match validate(directory) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error),
        }
        let mut result = Ok(());
        for entry in fs::read_dir(directory)? {
            result = result.and(entry.and_then(|entry| self.include(directory, entry)));
        }
        result
    }

    fn include(&mut self, directory: &Path, entry: fs::DirEntry) -> io::Result<()> {
        let name = entry.file_name();
        let Some(key) = name.to_str().and_then(|s| s.strip_suffix(".store")) else {
            return Ok(());
        };
        if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Ok(());
        }
        match identity(directory, key)? {
            Identity::Verified(_) => self.registered.insert(key.to_owned()),
            Identity::Unbound => self.unbound.insert(key.to_owned()),
        };
        Ok(())
    }

    pub(super) fn check_bound(&self) -> io::Result<()> {
        if !self.unbound.is_empty() {
            return Err(invalid_identity());
        }
        Ok(())
    }

    pub(super) fn preserve_unbound(self, directory: &Path) -> io::Result<()> {
        if self.unbound.is_empty() {
            return Ok(());
        }
        validate(directory)?;
        let recovery = directory.join(format!("store-recovery-{}", Uuid::new_v4()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new().mode(0o700).create(&recovery)?;
        }
        #[cfg(not(unix))]
        fs::create_dir(&recovery)?;
        for key in self.unbound {
            validate(&recovery)?;
            if !matches!(identity(directory, &key)?, Identity::Unbound) {
                return Err(invalid_identity());
            }
            let name = format!("{key}.store");
            fs::rename(directory.join(&name), recovery.join(&name))?;
        }
        Ok(())
    }
}

fn identity(directory: &Path, key: &str) -> io::Result<Identity> {
    let path = directory.join(format!("{key}.store"));
    let bytes = read_bounded(&path, MAX_RECORD_BYTES)?;
    let record: Record = serde_json::from_slice(&bytes).map_err(|_| invalid_identity())?;
    let root = directory.parent().ok_or_else(invalid_identity)?;
    if BrowserProfile::store_key(Some(root), &record.owner) != key {
        return Ok(Identity::Unbound);
    }
    Ok(Identity::Verified(record))
}

fn invalid_identity() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, "Invalid browser store identity")
}
