use anyhow::{Context, Result, ensure};
use desktop_core::profile_path::{Kind, ProfilePathError, location, profile_directory};
use same_file::Handle;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
};

const MARKER: &str = ".codevisor-rust-profile";
const SIGNATURE: &[u8] = b"Codevisor Rust Alpha profile v1\n";

pub(crate) struct ResetTarget(Arc<Opened>);

impl ResetTarget {
    pub(super) fn verify(self, directory: &Directory) -> Result<()> {
        ensure!(
            Arc::ptr_eq(&self.0, &directory.0),
            "The selected profile changed."
        );
        directory.checked()?;
        Ok(())
    }
}

#[derive(Clone)]
pub(crate) struct Directory(Arc<Opened>);

struct Opened {
    root: PathBuf,
    folder: Handle,
    lock: Option<Handle>,
}

impl Directory {
    pub(crate) fn checked(&self) -> Result<&Path> {
        let root = &self.0.root;
        ensure!(
            profile_directory(root)? == *root && Handle::from_path(root)? == self.0.folder,
            "The desktop profile folder has been replaced."
        );
        if let Some(lock) = &self.0.lock {
            let path = root.join("client.lock");
            ensure!(
                regular(&path)? && Handle::from_path(path)? == *lock,
                "The desktop profile lock has been replaced."
            );
            verify(root)?;
        }
        Ok(root)
    }

    pub(crate) fn prepare_reset(self) -> Result<ResetTarget> {
        let root = self.checked()?;
        super::previews::preflight(&self)?;
        let mut directories = vec![root.to_owned()];
        while let Some(directory) = directories.pop() {
            for entry in fs::read_dir(&directory)? {
                let entry = entry?;
                if !entry.file_type()?.is_dir() {
                    continue;
                }
                let path = entry.path();
                if Kind::at(&path)? != Kind::Directory {
                    continue;
                }
                ensure!(
                    !contains_profile(&path)?,
                    "Move the nested desktop profile at {} outside this folder first.",
                    path.display()
                );
                directories.push(path);
            }
        }
        Ok(ResetTarget(self.0))
    }

    #[cfg(test)]
    pub(crate) fn for_draft_test(path: &Path) -> Result<Self> {
        let root = profile_directory(path)?;
        let folder = Handle::from_path(&root)?;
        Ok(Self(Arc::new(Opened {
            root,
            folder,
            lock: None,
        })))
    }
}

fn regular(path: &Path) -> Result<bool> {
    match Kind::at(path)? {
        Kind::File => Ok(true),
        Kind::Missing => Ok(false),
        Kind::Redirected => anyhow::bail!(ProfilePathError::Redirected),
        Kind::Directory | Kind::Other => anyhow::bail!(ProfilePathError::Unverified),
    }
}

fn contains_profile(dir: &Path) -> Result<bool> {
    Ok(Kind::at(&dir.join(MARKER))? != Kind::Missing
        || (Kind::at(&dir.join("client.lock"))? == Kind::File
            && Kind::at(&dir.join("profile.json"))? == Kind::File))
}

fn independent(dir: &Path) -> Result<()> {
    for parent in dir
        .ancestors()
        .skip(1)
        .filter(|parent| parent.file_name().is_some())
    {
        ensure!(!contains_profile(parent)?, ProfilePathError::Nested);
    }
    Ok(())
}

fn legacy(dir: &Path) -> Result<bool> {
    if !regular(&dir.join("client.lock"))? {
        return Ok(false);
    }
    let path = dir.join("profile.json");
    if !regular(&path)? {
        return Ok(fs::read_dir(dir)?
            .all(|entry| entry.is_ok_and(|item| item.file_name() == "client.lock")));
    }
    let profile: serde_json::Value = serde_json::from_slice(&fs::read(path)?)?;
    let settings = &profile["settings"];
    Ok(profile["servers"].is_object()
        && profile["remembered"].is_object()
        && profile["device_origins"].is_array()
        && profile["project_choices"]["composer.favoriteProjects"].is_array()
        && settings["confirmBeforeClosingWorkingChat"].is_boolean()
        && settings["notificationSoundsEnabled"].is_boolean()
        && settings["alphaUpdatesEnabled"].is_boolean()
        && serde_json::from_value::<super::Preferences>(profile).is_ok())
}

pub(super) fn verify(dir: &Path) -> Result<()> {
    let marker = dir.join(MARKER);
    ensure!(
        dir.symlink_metadata()?.is_dir() && regular(&marker)? && fs::read(marker)? == SIGNATURE,
        ProfilePathError::Unverified
    );
    Ok(())
}

pub(super) fn lock(path: &Path) -> Result<Directory> {
    let root = location(path)?;
    let dir = &root;
    independent(dir)?;
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(dir)?;
    profile_directory(dir)?;
    let folder = Handle::from_path(dir)?;
    let marker = dir.join(MARKER);
    let established = regular(&marker)?;
    if established {
        verify(dir)?;
    } else {
        ensure!(
            Kind::at(&dir.join("pending-reset.json"))? == Kind::Missing,
            "A reset record needs its original desktop profile."
        );
        ensure!(
            fs::read_dir(dir)?.next().is_none() || legacy(dir)?,
            ProfilePathError::UnrelatedFiles
        );
    }
    for file in [
        "client.lock",
        "profile.json",
        "drafts.json",
        "pending-reset.json",
    ] {
        regular(&dir.join(file))?;
    }
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("client.lock"))?;
    lock.try_lock()
        .context("This Rust profile is already open. Choose a different --profile.")?;
    if !established {
        let mut file = tempfile::NamedTempFile::new_in(dir)?;
        file.write_all(SIGNATURE)?;
        file.as_file().sync_all()?;
        file.persist_noclobber(marker)?;
    }
    let held = Directory(Arc::new(Opened {
        root,
        folder,
        lock: Some(Handle::from_file(lock)?),
    }));
    held.checked()?;
    Ok(held)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_rejected(path: &Path, reason: ProfilePathError) {
        let error = lock(path).err().expect("profile should be rejected");
        assert_eq!(error.downcast_ref::<ProfilePathError>(), Some(&reason));
    }

    #[test]
    fn a_file_in_the_profile_path_is_not_a_redirect() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let file = temp.path().join("file");
        fs::write(&file, b"untouched")?;
        assert_rejected(&file.join("profile"), ProfilePathError::NotDirectory);
        assert_eq!(fs::read(file)?, b"untouched");
        Ok(())
    }

    #[test]
    fn nested_profiles_are_rejected_before_creating_subfolders() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let child = root.join("new");
        let nested = child.join("profile");
        fs::write(root.join(MARKER), SIGNATURE)?;
        assert_rejected(&nested, ProfilePathError::Nested);
        fs::remove_file(root.join(MARKER))?;
        fs::write(root.join("client.lock"), b"")?;
        fs::write(root.join("profile.json"), b"{}")?;
        assert_rejected(&nested, ProfilePathError::Nested);
        assert!(!child.exists());
        Ok(())
    }

    #[test]
    fn refuses_an_unrelated_folder_before_touching_files() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        fs::create_dir(root.join("attachments"))?;
        fs::write(root.join("profile.json"), b"{}")?;
        assert_rejected(root, ProfilePathError::UnrelatedFiles);
        assert!(!root.join("client.lock").exists());
        assert!(!root.join(MARKER).exists());
        assert_eq!(fs::read(root.join("profile.json"))?, b"{}");
        Ok(())
    }

    #[test]
    fn lookalike_files_cannot_authorize_orphan_cleanup() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let attachment = root
            .join("attachments")
            .join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&attachment)?;
        fs::write(attachment.join("notes.txt"), b"retain me")?;
        fs::write(root.join("client.lock"), b"")?;
        fs::write(
            root.join("profile.json"),
            br#"{"servers":{},"settings":{},"remembered":{}}"#,
        )?;
        fs::write(root.join("drafts.json"), b"{}")?;
        assert_rejected(root, ProfilePathError::UnrelatedFiles);
        assert!(!root.join(MARKER).exists());
        assert_eq!(fs::read(attachment.join("notes.txt"))?, b"retain me");
        Ok(())
    }

    #[test]
    fn reset_refuses_existing_nested_profiles_including_older_versions() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("first");
        let first = lock(&root)?;
        let second = temp.path().join("second");
        drop(lock(&second)?);
        let nested = root.join("FileDrafts/second");
        fs::create_dir_all(nested.parent().unwrap())?;
        fs::rename(&second, &nested)?;
        assert!(first.clone().prepare_reset().is_err());
        fs::remove_file(nested.join(MARKER))?;
        fs::write(nested.join("profile.json"), b"{}")?;
        assert!(first.clone().prepare_reset().is_err());
        assert!(!root.join("pending-reset.json").exists());
        fs::rename(&nested, &second)?;
        first.prepare_reset()?;
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn replacing_the_locked_file_invalidates_pending_changes() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let guard = lock(temp.path())?;
        let lock_path = temp.path().join("client.lock");
        fs::rename(&lock_path, temp.path().join("old.lock"))?;
        fs::write(&lock_path, b"")?;
        assert!(guard.checked().is_err());
        assert!(guard.prepare_reset().is_err());
        Ok(())
    }

    #[test]
    fn adopts_a_recognizable_existing_alpha_and_detects_replacement() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        fs::write(root.join("client.lock"), b"")?;
        let data = serde_json::to_vec(&crate::profile::Preferences::default())?;
        fs::write(root.join("profile.json"), &data)?;
        let guard = lock(root)?;
        verify(root)?;
        assert_eq!(fs::read(root.join("profile.json"))?, data);
        fs::write(root.join(MARKER), b"something else")?;
        assert!(verify(root).is_err());
        drop(guard);
        assert_rejected(root, ProfilePathError::Unverified);
        assert_eq!(fs::read(root.join(MARKER))?, b"something else");
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn never_follows_replaced_profile_or_lock_links() -> Result<()> {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir()?;
        let root = temp.path();
        let other = tempfile::tempdir()?;
        symlink(root, other.path().join("alias"))?;
        assert_rejected(&other.path().join("alias"), ProfilePathError::Redirected);
        assert_rejected(
            &other.path().join("alias/absent/folder"),
            ProfilePathError::Redirected,
        );
        assert!(!root.join("absent").exists());
        drop(lock(root)?);
        fs::remove_file(root.join("client.lock"))?;
        symlink(other.path().join("untouched"), root.join("client.lock"))?;
        assert_rejected(root, ProfilePathError::Redirected);
        assert!(!other.path().join("untouched").exists());
        Ok(())
    }
}
