use super::{Store, digest, ignore_missing, validate_path};
use std::{
    fs, io,
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex, Weak, atomic::AtomicBool},
};

pub(super) struct DraftRoot {
    directory: PathBuf,
    stores: Mutex<Vec<Weak<Store>>>,
}

impl DraftRoot {
    pub(super) fn for_profile(profile: &Path) -> io::Result<Arc<Self>> {
        static ROOTS: Mutex<Vec<Weak<DraftRoot>>> = Mutex::new(Vec::new());

        let directory = profile_path(profile)?.join("FileDrafts");
        let mut roots = ROOTS.lock().unwrap();
        roots.retain(|root| root.strong_count() > 0);
        if let Some(root) = roots
            .iter()
            .filter_map(Weak::upgrade)
            .find(|root| root.directory == directory)
        {
            return Ok(root);
        }
        let root = Arc::new(Self {
            directory,
            stores: Mutex::default(),
        });
        roots.push(Arc::downgrade(&root));
        Ok(root)
    }

    pub(super) fn open(self: &Arc<Self>, machine_id: &str) -> Arc<Store> {
        let mut stores = self.stores.lock().unwrap();
        stores.retain(|store| store.strong_count() > 0);
        let store = Arc::new(Store {
            root: self.clone(),
            directory: self.directory.join(digest(machine_id)),
            active: AtomicBool::new(true),
            pending: Mutex::default(),
            io: Mutex::default(),
        });
        stores.push(Arc::downgrade(&store));
        store
    }

    pub(super) fn reset(&self) -> io::Result<()> {
        let mut stores = self.stores.lock().unwrap();
        for store in stores.drain(..).filter_map(|store| store.upgrade()) {
            store.discard();
        }
        self.check_directory()?;
        ignore_missing(fs::remove_dir_all(&self.directory))
    }

    pub(super) fn reset_machine(&self, store: &Arc<Store>) -> io::Result<()> {
        let mut stores = self.stores.lock().unwrap();
        let Some(index) = stores
            .iter()
            .position(|entry| entry.as_ptr() == Arc::as_ptr(store))
        else {
            return Ok(());
        };
        store.discard();
        store.check_directory()?;
        ignore_missing(fs::remove_dir_all(&store.directory))?;
        stores.swap_remove(index);
        Ok(())
    }

    pub(super) fn check_directory(&self) -> io::Result<()> {
        validate_path(self.directory.parent().unwrap(), fs::Metadata::is_dir)?;
        validate_path(&self.directory, fs::Metadata::is_dir)
    }
}

fn profile_path(profile: &Path) -> io::Result<PathBuf> {
    if profile.file_name().is_none()
        || profile
            .components()
            .any(|part| part == Component::ParentDir)
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid client profile",
        ));
    }
    let profile = profile.components().as_path();
    validate_path(profile, fs::Metadata::is_dir)?;
    let absolute = std::path::absolute(profile)?;
    for ancestor in absolute.ancestors() {
        match ancestor.canonicalize() {
            Ok(base) => return Ok(base.join(absolute.strip_prefix(ancestor).unwrap())),
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::NotFound,
        "Missing profile root",
    ))
}
