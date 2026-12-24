use anyhow::{Context, Result, ensure};
use std::{
    fmt, fs, io,
    path::{Component, Path, PathBuf},
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProfilePathError {
    Invalid,
    NotDirectory,
    Redirected,
    Nested,
    UnrelatedFiles,
    Unverified,
}

impl fmt::Display for ProfilePathError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::Invalid => "Choose an absolute desktop profile directory",
            Self::NotDirectory => "Expected a directory in the desktop profile path",
            Self::Redirected => "Expected a local profile path without symbolic links",
            Self::Nested => "Choose a folder outside the existing desktop profile.",
            Self::UnrelatedFiles => {
                "This folder already contains unrelated files. Choose an empty directory for --profile."
            }
            Self::Unverified => "Could not verify the desktop profile directory.",
        })
    }
}

impl std::error::Error for ProfilePathError {}

/// Resolve the same application data root for startup and every per-profile store.
pub fn configured() -> Result<PathBuf> {
    let dir = match std::env::var_os("CODEVISOR_DESKTOP_DATA") {
        Some(path) => PathBuf::from(path),
        None => dirs::data_local_dir()
            .context("Missing local app data directory")?
            .join(default_name(cfg!(debug_assertions))),
    };
    location(&dir)
}

fn default_name(debug: bool) -> &'static str {
    if debug {
        "Codevisor Rust Development"
    } else {
        "Codevisor Rust Alpha"
    }
}

#[derive(PartialEq, Eq)]
pub enum Kind {
    Missing,
    File,
    Directory,
    Redirected,
    Other,
}

impl Kind {
    pub fn at(path: &Path) -> Result<Self> {
        match path.symlink_metadata() {
            Ok(info) => Ok(Self::of(&info)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Self::Missing),
            Err(error) => Err(error.into()),
        }
    }

    pub fn of(info: &fs::Metadata) -> Self {
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
            if info.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Self::Redirected;
            }
        }
        if info.is_symlink() {
            Self::Redirected
        } else if info.is_dir() {
            Self::Directory
        } else if info.is_file() {
            Self::File
        } else {
            Self::Other
        }
    }
}

pub fn profile_directory(root: &Path) -> Result<PathBuf> {
    validate(root, false)
}

pub fn location(root: &Path) -> Result<PathBuf> {
    validate(root, true)
}

fn validate(root: &Path, allow_missing: bool) -> Result<PathBuf> {
    ensure!(
        root.is_absolute() && root.file_name().is_some(),
        ProfilePathError::Invalid
    );
    let mut path = PathBuf::new();
    for part in root.components() {
        ensure!(part != Component::ParentDir, ProfilePathError::Invalid);
        path.push(part.as_os_str());
        if !matches!(part, Component::Normal(_)) {
            continue;
        }
        #[cfg(target_os = "macos")]
        if path != root
            && let Some(target) = system_temporary_alias(&path)
        {
            path = profile_directory(&target)?;
        }
        match Kind::at(&path)? {
            Kind::Directory => (),
            Kind::Missing if allow_missing => (),
            Kind::Missing => anyhow::bail!(
                "Expected a local directory without symbolic links at {}",
                path.display()
            ),
            Kind::Redirected => anyhow::bail!(ProfilePathError::Redirected),
            Kind::File | Kind::Other => anyhow::bail!(ProfilePathError::NotDirectory),
        }
    }
    Ok(path)
}

#[cfg(target_os = "macos")]
fn system_temporary_alias(path: &Path) -> Option<PathBuf> {
    let target = match path.to_str() {
        Some("/var") => "private/var",
        Some("/tmp") => "private/tmp",
        _ => return None,
    };
    let link = fs::read_link(path).ok()?;
    let absolute = Path::new("/").join(target);
    (link == Path::new(target) || link == absolute).then_some(absolute)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_locations_require_an_absolute_folder_without_parent_traversal() {
        let root = if cfg!(windows) { r"C:\" } else { "/" };
        for path in [
            PathBuf::from("relative"),
            PathBuf::from(root),
            Path::new(root).join("..").join("profile"),
        ] {
            let error = location(&path).unwrap_err();
            assert_eq!(
                error.downcast_ref::<ProfilePathError>(),
                Some(&ProfilePathError::Invalid)
            );
        }
    }

    #[test]
    fn a_debug_binary_without_the_launcher_uses_its_own_storage() {
        assert_ne!(default_name(true), default_name(false));
        assert_eq!(default_name(false), "Codevisor Rust Alpha");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn temporary_aliases_share_the_same_store() -> Result<()> {
        for alias in ["tmp", "var"] {
            let path = Path::new("/").join(alias).join("codevisor-tests");
            assert_eq!(
                location(&path)?,
                Path::new("/private").join(alias).join("codevisor-tests")
            );
        }
        Ok(())
    }
}
