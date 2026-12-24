use crate::{
    document::{Buffer, Snapshot},
    editor::Documents,
};
use desktop_core::profile_path::Kind;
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

mod recovery;
mod root;
pub(crate) use recovery::LegacyBackup;
use root::{DraftRoot, Namespace};

#[derive(Clone)]
pub struct InspectorProfile {
    store: Arc<Store>,
    pub(crate) documents: Documents,
}

impl InspectorProfile {
    pub fn new(profile_dir: impl AsRef<Path>, machine_id: &str) -> io::Result<Self> {
        Self::guarded(profile_dir, machine_id, || true)
    }

    pub fn guarded(
        profile_dir: impl AsRef<Path>,
        machine_id: &str,
        verify: impl Fn() -> bool + Send + Sync + 'static,
    ) -> io::Result<Self> {
        if machine_id.trim().is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Missing machine ID",
            ));
        }
        Self::open(
            profile_dir.as_ref(),
            Namespace::Legacy(machine_id),
            Box::new(verify),
        )
    }

    pub fn for_owner(
        profile_dir: impl AsRef<Path>,
        owner: &str,
        legacy: &str,
        verify: impl Fn() -> bool + Send + Sync + 'static,
    ) -> io::Result<Self> {
        if owner.trim().is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Missing draft owner",
            ));
        }
        Self::open(
            profile_dir.as_ref(),
            Namespace::Owner { owner, legacy },
            Box::new(verify),
        )
    }

    fn open(profile_dir: &Path, namespace: Namespace<'_>, verify: Verifier) -> io::Result<Self> {
        let root = DraftRoot::for_profile(profile_dir)?;
        Ok(Self {
            store: root.open(namespace, verify)?,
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
        self.flush()?;
        self.store.root.close(&self.store);
        Ok(())
    }

    pub fn reset_local(&self) -> io::Result<()> {
        self.store.root.reset_machine(&self.store)?;
        self.documents.clear();
        Ok(())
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

type Verifier = Box<dyn Fn() -> bool + Send + Sync>;

struct Store {
    root: Arc<DraftRoot>,
    verifier: Mutex<Option<Verifier>>,
    directory: PathBuf,
    legacy_directory: Option<PathBuf>,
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
        self.store.check_file(&self.file)?;
        validate_path(&next.file, Kind::File)?;
        let change = self.store.pending.lock().unwrap().get(&self.file).cloned();
        if let Some(change) = change {
            self.store.commit(&self.file, change)?;
            self.store.check_file(&next.file)?;
        }
        if self.store.pending.lock().unwrap().contains_key(&next.file) || next.file.try_exists()? {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "Another local draft exists",
            ));
        }
        if self.file.try_exists()? {
            self.store.check_file(&self.file)?;
            fs::hard_link(&self.file, &next.file)?;
            self.store.check_file(&self.file)?;
            fs::remove_file(&self.file)?;
        }
        Ok(())
    }

    pub fn load(&self) -> io::Result<Option<Draft>> {
        let _guard = self.store.io.lock().unwrap();
        if !self.active() {
            return Ok(None);
        }
        let change = self.store.pending.lock().unwrap().get(&self.file).cloned();
        if let Some(change) = change {
            self.store.check_profile()?;
            return Ok(change.0.clone());
        }

        self.store.check_file(&self.file)?;
        let bytes = match fs::read(&self.file) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            result => result?,
        };
        self.store.check_profile()?;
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

    fn check_guard(&self) -> io::Result<()> {
        let verifier = self.verifier.lock().unwrap();
        if !verifier.as_ref().is_some_and(|verify| verify()) {
            return Err(profile_changed());
        }
        Ok(())
    }

    fn release_guard(&self) {
        self.verifier.lock().unwrap().take();
    }

    fn check_profile(&self) -> io::Result<()> {
        self.check_guard()?;
        self.root.check_profile()
    }

    fn check_directory(&self) -> io::Result<()> {
        self.check_guard()?;
        self.root.check_directory()?;
        validate_path(&self.directory, Kind::Directory)?;
        Ok(())
    }

    fn check_file(&self, path: &Path) -> io::Result<()> {
        self.check_directory()?;
        validate_path(path, Kind::File)?;
        Ok(())
    }

    fn commit(&self, path: &Path, change: Arc<Change>) -> io::Result<()> {
        if let Some(draft) = &change.0 {
            self.persist(path, |file| write_backup(file, draft))?;
        } else {
            self.check_file(path)?;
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

    fn persist(
        &self,
        path: &Path,
        write: impl FnOnce(&fs::File) -> io::Result<()>,
    ) -> io::Result<()> {
        self.check_file(path)?;
        fs::create_dir_all(&self.directory)?;
        self.check_directory()?;
        let mut temp = NamedTempFile::new_in(&self.directory)?;
        temp.disable_cleanup(true);
        self.check_directory()?;
        let written = write(temp.as_file());
        self.check_file(path)?;
        temp.disable_cleanup(false);
        written?;
        if let Err(mut error) = temp.persist(path) {
            error.file.disable_cleanup(self.check_directory().is_err());
            return Err(error.error);
        }
        Ok(())
    }
}

fn write_backup(file: &fs::File, draft: &Draft) -> io::Result<()> {
    #[derive(Serialize)]
    struct Backup<'a> {
        text: String,
        base: &'a Snapshot,
    }
    let backup = Backup {
        text: draft.text.to_string(),
        base: &draft.base,
    };
    let mut writer = io::BufWriter::new(file);
    serde_json::to_writer(&mut writer, &backup)?;
    io::Write::flush(&mut writer)?;
    file.sync_all()
}

fn digest(key: &str) -> String {
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(key.as_bytes()) {
        write!(hex, "{byte:02x}").unwrap();
    }
    hex
}

fn profile_changed() -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        "The draft profile has changed",
    )
}

fn validate_path(path: &Path, expected: Kind) -> io::Result<Option<fs::Metadata>> {
    let metadata = match fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        result => result?,
    };
    if Kind::of(&metadata) != expected {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Unsafe draft path",
        ));
    }
    Ok(Some(metadata))
}

fn ignore_missing(result: io::Result<()>) -> io::Result<()> {
    match result {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

#[cfg(test)]
mod tests;
