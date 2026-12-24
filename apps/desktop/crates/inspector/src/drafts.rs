use crate::{
    document::{Buffer, Snapshot},
    editor::Documents,
};
use gpui_component::input::Rope;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tempfile::NamedTempFile;

mod root;
use root::DraftRoot;

#[derive(Clone)]
pub struct InspectorProfile {
    store: Arc<Store>,
    pub(crate) documents: Documents,
}

impl InspectorProfile {
    pub fn new(profile_dir: impl AsRef<Path>, machine_id: &str) -> io::Result<Self> {
        if machine_id.trim().is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Missing machine ID",
            ));
        }
        let root = DraftRoot::for_profile(profile_dir.as_ref())?;
        Ok(Self {
            store: root.open(machine_id),
            documents: Documents::default(),
        })
    }

    pub fn flush(&self) -> io::Result<()> {
        let _guard = self.store.io.lock().unwrap();
        self.store.flush()
    }

    pub fn shutdown(&self) -> io::Result<()> {
        self.store.active.store(false, Ordering::Release);
        self.documents.clear();
        self.flush()
    }

    pub fn reset_local(&self) -> io::Result<()> {
        self.documents.clear();
        self.store.root.reset_machine(&self.store)
    }

    pub fn reset_profile(profile_dir: impl AsRef<Path>) -> io::Result<()> {
        DraftRoot::for_profile(profile_dir.as_ref())?.reset()
    }

    pub(crate) fn active(&self) -> bool {
        self.store.active.load(Ordering::Acquire)
    }

    pub(crate) fn draft(&self, path: &str) -> DraftFile {
        DraftFile {
            store: self.store.clone(),
            file: self.store.directory.join(format!("{}.json", digest(path))),
        }
    }
}

struct Store {
    root: Arc<DraftRoot>,
    directory: PathBuf,
    active: AtomicBool,
    pending: Mutex<HashMap<PathBuf, Arc<Change>>>,
    io: Mutex<()>,
}

#[derive(Clone)]
pub(crate) struct DraftFile {
    store: Arc<Store>,
    file: PathBuf,
}

#[derive(Clone)]
pub(crate) struct Draft {
    pub text: Rope,
    pub base: Arc<Snapshot>,
}

struct Change(Option<Draft>);

impl DraftFile {
    pub fn active(&self) -> bool {
        self.store.active.load(Ordering::Acquire)
    }

    pub fn relocate(&self, next: &Self) -> io::Result<()> {
        if !Arc::ptr_eq(&self.store, &next.store) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Different machines",
            ));
        }
        let _guard = self.store.io.lock().unwrap();
        if !self.active() || self.file == next.file {
            return Ok(());
        }
        self.store.check_directory()?;
        validate_path(&self.file, fs::Metadata::is_file)?;
        validate_path(&next.file, fs::Metadata::is_file)?;
        let change = self.store.pending.lock().unwrap().get(&self.file).cloned();
        if let Some(change) = change {
            self.store.commit(&self.file, change)?;
        }
        if self.store.pending.lock().unwrap().contains_key(&next.file) || next.file.try_exists()? {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "Another local draft exists",
            ));
        }
        if self.file.try_exists()? {
            fs::hard_link(&self.file, &next.file)?;
            fs::remove_file(&self.file)?;
        }
        Ok(())
    }

    pub fn load(&self) -> io::Result<Option<Draft>> {
        let _guard = self.store.io.lock().unwrap();
        if !self.active() {
            return Ok(None);
        }
        if let Some(change) = self.store.pending.lock().unwrap().get(&self.file) {
            return Ok(change.0.clone());
        }

        self.store.check_directory()?;
        validate_path(&self.file, fs::Metadata::is_file)?;
        let bytes = match fs::read(&self.file) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            result => result?,
        };
        #[derive(Deserialize)]
        struct Backup {
            text: String,
            base: Snapshot,
        }
        let Backup { text, base } = serde_json::from_slice(&bytes)?;
        if base.content.is_none() || base.version.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Invalid draft base",
            ));
        }
        Ok(Some(Draft {
            text: Rope::from(text),
            base: Arc::new(base),
        }))
    }

    pub fn capture(&self, buffer: &Buffer, text: &Rope) {
        let Some(base) = &buffer.base else {
            return;
        };
        self.stage(buffer.dirty.then(|| Draft {
            text: text.clone(),
            base: base.clone(),
        }));
    }

    fn stage(&self, draft: Option<Draft>) {
        let mut pending = self.store.pending.lock().unwrap();
        if self.active() {
            pending.insert(self.file.clone(), Arc::new(Change(draft)));
        }
    }

    pub fn flush(&self) -> io::Result<()> {
        let _guard = self.store.io.lock().unwrap();
        let change = self.store.pending.lock().unwrap().get(&self.file).cloned();
        if let Some(change) = change {
            self.store.commit(&self.file, change)?;
        }
        Ok(())
    }
}

impl Store {
    fn discard(&self) {
        self.active.store(false, Ordering::Release);
        let _guard = self.io.lock().unwrap();
        self.pending.lock().unwrap().clear();
    }

    fn flush(&self) -> io::Result<()> {
        let pending = self.pending.lock().unwrap().clone();
        let mut result = Ok(());
        for (path, change) in pending {
            result = result.and(self.commit(&path, change));
        }
        result
    }

    fn check_directory(&self) -> io::Result<()> {
        self.root.check_directory()?;
        validate_path(&self.directory, fs::Metadata::is_dir)
    }

    fn commit(&self, path: &Path, change: Arc<Change>) -> io::Result<()> {
        self.check_directory()?;
        if let Some(draft) = &change.0 {
            fs::create_dir_all(&self.directory)?;
            write_backup(path, draft)?;
        } else {
            ignore_missing(fs::remove_file(path))?;
        }
        let mut pending = self.pending.lock().unwrap();
        if pending
            .get(path)
            .is_some_and(|latest| Arc::ptr_eq(latest, &change))
        {
            pending.remove(path);
        }
        Ok(())
    }
}

fn write_backup(path: &Path, draft: &Draft) -> io::Result<()> {
    #[derive(Serialize)]
    struct Backup<'a> {
        text: String,
        base: &'a Snapshot,
    }
    let backup = Backup {
        text: draft.text.to_string(),
        base: &draft.base,
    };
    let mut temp = NamedTempFile::new_in(path.parent().unwrap())?;
    {
        let mut writer = io::BufWriter::new(&mut temp);
        serde_json::to_writer(&mut writer, &backup)?;
        io::Write::flush(&mut writer)?;
    }
    temp.as_file().sync_all()?;
    temp.persist(path)?;
    Ok(())
}

fn digest(key: &str) -> String {
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(key.as_bytes()) {
        write!(hex, "{byte:02x}").unwrap();
    }
    hex
}

fn validate_path(path: &Path, expected: fn(&fs::Metadata) -> bool) -> io::Result<()> {
    let metadata = match fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        result => result?,
    };
    #[cfg(windows)]
    let redirected = {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    };
    #[cfg(not(windows))]
    let redirected = metadata.is_symlink();
    if redirected || !expected(&metadata) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Unsafe draft path",
        ));
    }
    Ok(())
}

fn ignore_missing(result: io::Result<()>) -> io::Result<()> {
    match result {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

#[cfg(test)]
mod tests;
