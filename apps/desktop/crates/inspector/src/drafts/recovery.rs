use super::{DraftFile, Kind, Store, profile_changed, validate_path};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, atomic::Ordering},
};
use tempfile::NamedTempFile;

#[derive(Clone)]
pub(crate) struct LegacyBackup {
    store: Arc<Store>,
    file: PathBuf,
    receipt: PathBuf,
}

impl DraftFile {
    pub(crate) fn legacy_backup(&self) -> Option<LegacyBackup> {
        let directory = self.store.legacy_directory.as_ref()?;
        let _guard = self.store.io.lock().unwrap();
        let backup = LegacyBackup {
            store: self.store.clone(),
            file: directory.join(self.file.file_name()?),
            receipt: self.file.with_extension("exported"),
        };
        backup.verify().ok()?;
        if backup.already_exported().unwrap_or(false) {
            return None;
        }
        Some(backup)
    }
}

impl LegacyBackup {
    fn already_exported(&self) -> io::Result<bool> {
        let Some(info) = validate_path(&self.receipt, Kind::File)? else {
            return Ok(false);
        };
        if info.len() != 32 {
            return Ok(false);
        }
        let mut expected = [0; 32];
        fs::File::open(&self.receipt)?.read_exact(&mut expected)?;
        let mut digest = Sha256::new();
        let mut original = fs::File::open(&self.file)?;
        let mut buffer = [0; 8192];
        loop {
            let read = original.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            digest.update(&buffer[..read]);
        }
        self.verify()?;
        Ok(expected == <[u8; 32]>::from(digest.finalize()))
    }

    pub(crate) fn save_copy(&self, destination: &Path) -> io::Result<()> {
        #[derive(Deserialize)]
        struct LegacyText {
            text: String,
        }

        let _guard = self.store.io.lock().unwrap();
        self.verify()?;
        let name = destination.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        let directory = self.copy_directory(destination)?;
        let bytes = fs::read(&self.file)?;
        self.verify()?;
        let LegacyText { text } =
            serde_json::from_slice(&bytes).map_err(|_| io::ErrorKind::InvalidData)?;
        let mut staged = NamedTempFile::new_in(&directory)?;
        staged.write_all(text.as_bytes())?;
        staged.as_file().sync_all()?;
        self.verify()?;
        staged
            .persist_noclobber(directory.join(name))
            .map_err(|error| error.error)?;
        let _ = self.store.persist(&self.receipt, |mut file| {
            file.write_all(&Sha256::digest(&bytes))?;
            file.sync_all()
        });
        Ok(())
    }

    fn verify(&self) -> io::Result<()> {
        if !self.store.active.load(Ordering::Acquire) {
            return Err(profile_changed());
        }
        self.store.check_directory()?;
        validate_path(self.file.parent().unwrap(), Kind::Directory)?;
        validate_path(&self.file, Kind::File)?.ok_or(io::ErrorKind::NotFound)?;
        Ok(())
    }

    fn copy_directory(&self, destination: &Path) -> io::Result<PathBuf> {
        let parent = destination.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let directory = parent.canonicalize()?;
        let drafts = self.store.directory.parent().unwrap().canonicalize()?;
        if directory.starts_with(drafts) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Choose a new file outside the backup directory",
            ));
        }
        Ok(directory)
    }
}
