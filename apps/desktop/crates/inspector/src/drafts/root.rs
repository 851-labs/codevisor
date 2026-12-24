use super::{Kind, Store, Verifier, digest, ignore_missing, profile_changed, validate_path};
use desktop_core::profile_path::location;
use std::{
    fs, io,
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex, OnceLock, Weak, atomic::AtomicBool},
};

pub(super) struct DraftRoot {
    directory: PathBuf,
    profile: OnceLock<fs::Metadata>,
    stores: Mutex<Vec<Weak<Store>>>,
}

pub(super) enum Namespace<'a> {
    Legacy(&'a str),
    Owner { owner: &'a str, legacy: &'a str },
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
            profile: OnceLock::new(),
            stores: Mutex::default(),
        });
        roots.push(Arc::downgrade(&root));
        Ok(root)
    }

    pub(super) fn open(
        self: &Arc<Self>,
        namespace: Namespace<'_>,
        verify: Verifier,
    ) -> io::Result<Arc<Store>> {
        let (directory, legacy_directory) = match namespace {
            Namespace::Legacy(machine) => (self.directory.join(digest(machine)), None),
            Namespace::Owner { owner, legacy } => (
                self.directory.join(format!("owner-{}", digest(owner))),
                (!legacy.trim().is_empty()).then(|| self.directory.join(digest(legacy))),
            ),
        };
        let mut stores = self.stores.lock().unwrap();
        stores.retain(|store| store.strong_count() > 0);
        for store in stores.iter().filter_map(Weak::upgrade) {
            store.check_guard()?;
        }
        let store = Arc::new(Store {
            root: self.clone(),
            verifier: Mutex::new(Some(verify)),
            directory,
            legacy_directory,
            active: AtomicBool::new(true),
            pending: Mutex::default(),
            io: Mutex::default(),
        });
        store.check_profile()?;
        stores.push(Arc::downgrade(&store));
        Ok(store)
    }

    pub(super) fn close(&self, store: &Arc<Store>) {
        let mut stores = self.stores.lock().unwrap();
        stores.retain(|entry| entry.as_ptr() != Arc::as_ptr(store));
        store.release_guard();
    }

    pub(super) fn reset(&self) -> io::Result<()> {
        let mut stores = self.stores.lock().unwrap();
        let live: Vec<_> = stores.iter().filter_map(Weak::upgrade).collect();
        for store in &live {
            store.check_guard()?;
        }
        self.check_profile()?;
        for store in &live {
            store.discard();
        }
        for store in &live {
            store.check_guard()?;
        }
        self.check_directory()?;
        ignore_missing(fs::remove_dir_all(&self.directory))?;
        stores.clear();
        for store in live {
            store.release_guard();
        }
        Ok(())
    }

    pub(super) fn reset_machine(&self, store: &Arc<Store>) -> io::Result<()> {
        let mut stores = self.stores.lock().unwrap();
        let Some(index) = stores
            .iter()
            .position(|entry| entry.as_ptr() == Arc::as_ptr(store))
        else {
            return Ok(());
        };
        store.check_profile()?;
        store.discard();
        store.check_directory()?;
        ignore_missing(fs::remove_dir_all(&store.directory))?;
        stores.swap_remove(index);
        store.release_guard();
        Ok(())
    }

    pub(super) fn check_profile(&self) -> io::Result<()> {
        let path = self.directory.parent().unwrap();
        let Some(current) = validate_path(path, Kind::Directory)? else {
            return match self.profile.get() {
                None => Ok(()),
                Some(_) => Err(profile_changed()),
            };
        };
        let original = self.profile.get_or_init(|| current.clone());
        if !same_directory(original, &current)? {
            return Err(profile_changed());
        }
        Ok(())
    }

    pub(super) fn check_directory(&self) -> io::Result<()> {
        self.check_profile()?;
        validate_path(&self.directory, Kind::Directory)?;
        Ok(())
    }
}

#[cfg(unix)]
fn same_directory(original: &fs::Metadata, current: &fs::Metadata) -> io::Result<bool> {
    use std::os::unix::fs::MetadataExt;
    Ok((original.dev(), original.ino()) == (current.dev(), current.ino()))
}

#[cfg(not(unix))]
fn same_directory(original: &fs::Metadata, current: &fs::Metadata) -> io::Result<bool> {
    Ok(original.created()? == current.created()?)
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
    let absolute = std::path::absolute(profile.components().as_path())?;
    let absolute =
        location(&absolute).map_err(|error| io::Error::new(io::ErrorKind::InvalidInput, error))?;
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
