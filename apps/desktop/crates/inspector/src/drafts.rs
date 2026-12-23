use crate::{
    document::{Buffer, Snapshot},
    editor::Source,
};
use gpui::WeakEntity;
use gpui_component::input::Rope;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    cell::RefCell,
    collections::HashMap,
    fs, io,
    path::{Path, PathBuf},
    rc::Rc,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tempfile::NamedTempFile;

/// Share one profile across panes connected to the same stable machine ID.
/// Shut it down before replacing the connection or removing the client profile.
#[derive(Clone)]
pub struct InspectorProfile {
    store: Arc<Store>,
    documents: Rc<RefCell<HashMap<String, WeakEntity<Source>>>>,
}

impl InspectorProfile {
    pub fn new(profile_dir: impl AsRef<Path>, machine_id: &str) -> io::Result<Self> {
        let profile_dir = profile_dir.as_ref();
        if profile_dir.as_os_str().is_empty() || machine_id.trim().is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Missing client profile or machine ID",
            ));
        }
        Ok(Self {
            store: Arc::new(Store {
                directory: profile_dir.join("FileDrafts").join(digest(machine_id)),
                active: AtomicBool::new(true),
                pending: Mutex::default(),
                io: Mutex::default(),
            }),
            documents: Rc::default(),
        })
    }

    /// Drain edits still waiting for debounce, including any failed backups.
    pub fn flush(&self) -> io::Result<()> {
        let _guard = self.store.io.lock().unwrap();
        self.store.flush()
    }

    /// Stop new work and durably retain unsaved changes for the next connection.
    pub fn shutdown(&self) -> io::Result<()> {
        self.store.active.store(false, Ordering::Release);
        self.documents.borrow_mut().clear();
        self.flush()
    }

    /// Invalidate all clones before removing only this machine's local drafts.
    /// No workspace metadata or machine files are changed.
    pub fn reset_local(&self) -> io::Result<()> {
        self.store.active.store(false, Ordering::Release);
        self.documents.borrow_mut().clear();
        let _guard = self.store.io.lock().unwrap();
        self.store.pending.lock().unwrap().clear();
        self.store.check_directory()?;
        ignore_missing(fs::remove_dir_all(&self.store.directory))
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

    pub(crate) fn document(
        &self,
        path: &str,
        create: impl FnOnce() -> gpui::Entity<Source>,
    ) -> gpui::Entity<Source> {
        let mut documents = self.documents.borrow_mut();
        documents.retain(|_, weak| weak.upgrade().is_some());
        if let Some(source) = documents.get(path).and_then(WeakEntity::upgrade) {
            return source;
        }
        let source = create();
        documents.insert(path.to_owned(), source.downgrade());
        source
    }

    pub(crate) fn rename_document(
        &self,
        from: &str,
        to: &str,
        source: &gpui::Entity<Source>,
    ) -> bool {
        let mut documents = self.documents.borrow_mut();
        if !self.active()
            || documents
                .get(to)
                .and_then(WeakEntity::upgrade)
                .is_some_and(|other| other != *source)
        {
            return false;
        }
        documents.remove(from);
        documents.insert(to.to_owned(), source.downgrade());
        true
    }
}

struct Store {
    directory: PathBuf,
    active: AtomicBool,
    pending: Mutex<HashMap<PathBuf, Arc<Change>>>,
    // Never hold the pending map lock across disk I/O on behalf of an editor.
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

    // The editor is read-only during this handoff. Drain the last staged edit
    // before moving the durable backup, without replacing a destination draft.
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
        reject_symlink(&self.file)?;
        reject_symlink(&next.file)?;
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
        reject_symlink(&self.file)?;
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
    fn flush(&self) -> io::Result<()> {
        let pending = self.pending.lock().unwrap().clone();
        let mut result = Ok(());
        for (path, change) in pending {
            result = result.and(self.commit(&path, change));
        }
        result
    }

    fn check_directory(&self) -> io::Result<()> {
        reject_symlink(self.directory.parent().unwrap())?;
        reject_symlink(&self.directory)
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

fn reject_symlink(path: &Path) -> io::Result<()> {
    if path.is_symlink() {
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
