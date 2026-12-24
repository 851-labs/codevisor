use anyhow::{Context, Result, ensure};
use std::{
    fs,
    io::ErrorKind,
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::{Component, Path, PathBuf},
};

pub(super) struct Paths {
    data: PathBuf,
    cache: PathBuf,
    cookies: PathBuf,
}

impl Paths {
    pub(super) fn for_profile(key: &str) -> Result<Self> {
        let root = desktop_core::profile_path::configured()?;
        Self::new(&root, key)
    }

    fn new(root: &Path, key: &str) -> Result<Self> {
        ensure!(
            key.len() == 64 && key.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')),
            "Invalid WebKit profile"
        );
        ensure!(
            root.is_absolute()
                && !root.components().any(|part| part == Component::ParentDir)
                && root.to_str().is_some(),
            "Invalid browser profile directory"
        );
        let root: PathBuf = root.components().collect();
        let profile = root.join("browser-webkit").join(key);
        let data = profile.join("data");
        Ok(Self {
            cookies: data.join("cookies.sqlite"),
            cache: profile.join("cache"),
            data,
        })
    }

    pub(super) fn data(&self) -> Result<&str> {
        self.data.to_str().context("Invalid WebKit data directory")
    }

    pub(super) fn cache(&self) -> Result<&str> {
        self.cache
            .to_str()
            .context("Invalid WebKit cache directory")
    }

    pub(super) fn cookies(&self) -> Result<&str> {
        self.cookies.to_str().context("Invalid WebKit cookie store")
    }

    pub(super) fn prepare(&self) -> Result<()> {
        self.validate()?;
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true).mode(0o700);
        builder.create(&self.data)?;
        builder.create(&self.cache)?;
        self.validate()
    }

    pub(super) fn exists(&self) -> Result<bool> {
        self.validate()?;
        Ok(self.data.try_exists()? || self.cache.try_exists()?)
    }

    pub(super) fn validate(&self) -> Result<()> {
        let mut directory = PathBuf::new();
        for part in self.data.components() {
            directory.push(part);
            validate_path(&directory, fs::Metadata::is_dir)?;
        }
        validate_path(&self.cache, fs::Metadata::is_dir)?;
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let path = format!("{}{suffix}", self.cookies()?);
            validate_path(Path::new(&path), |info| info.is_file() && info.nlink() == 1)?;
        }
        Ok(())
    }
}

fn validate_path(path: &Path, valid: impl FnOnce(&fs::Metadata) -> bool) -> Result<()> {
    match path.symlink_metadata() {
        Ok(info) if valid(&info) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
        _ => anyhow::bail!("Invalid WebKit storage path"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BrowserProfile;
    use std::os::unix::fs::symlink;

    #[test]
    fn a_cold_lookup_finds_only_the_requested_machine_and_profile() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = &temp.path().canonicalize()?;
        let first = BrowserProfile::new(root, "../machine");
        let other = BrowserProfile::new(root, "other");
        let paths = Paths::new(root, &first.key)?;
        assert!(!paths.exists()?);
        paths.prepare()?;
        assert!(Paths::new(root, &first.key)?.exists()?);
        assert!(!Paths::new(root, &other.key)?.exists()?);
        assert!(!Paths::new(&root.join("other"), &first.key)?.exists()?);
        assert!(paths.data.is_dir() && paths.cache.is_dir());
        assert_ne!(paths.data, paths.cache);
        assert!(paths.cookies.starts_with(&paths.data));
        Ok(())
    }

    #[test]
    fn invalid_keys_and_redirected_stores_cannot_be_opened_or_cleared() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = &temp.path().canonicalize()?;
        for key in [
            "a".repeat(63),
            "A".repeat(64),
            format!("../{}", "0".repeat(61)),
        ] {
            assert!(Paths::new(root, &key).is_err());
        }

        let paths = Paths::new(root, &"a".repeat(64))?;
        let foreign = Paths::new(root, &"b".repeat(64))?;
        foreign.prepare()?;
        symlink(foreign.data.parent().unwrap(), paths.data.parent().unwrap())?;
        assert!(paths.exists().is_err());
        assert!(paths.prepare().is_err());
        fs::remove_file(paths.data.parent().unwrap())?;

        paths.prepare()?;
        fs::write(&foreign.cookies, [])?;
        fs::hard_link(&foreign.cookies, &paths.cookies)?;
        assert!(paths.prepare().is_err());
        assert!(paths.exists().is_err());
        fs::remove_file(&paths.cookies)?;
        symlink(&foreign.cookies, paths.data.join("cookies.sqlite-wal"))?;
        assert!(paths.exists().is_err());
        assert!(paths.prepare().is_err());
        assert!(foreign.exists()?);
        Ok(())
    }
}
