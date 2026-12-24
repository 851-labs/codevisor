use crate::{
    BUNDLE, Kind,
    link::{self, PREFIX, SCHEME_BYTES},
};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    io,
    path::{Component, Path},
};

pub(super) const FLAG: &str = "--codevisor-callback";
const WORKTREE_BYTES: usize = 6;
const PROFILE_BYTES: usize = 16;

#[derive(Clone)]
pub struct Callbacks {
    pub(super) scheme: String,
    pub(super) profile: String,
}

pub struct Launch {
    pub(super) target: Callbacks,
    pub(super) url: String,
}

impl Callbacks {
    pub fn bundled(profile: &Path) -> io::Result<Self> {
        let custom = std::env::var_os("CODEVISOR_DESKTOP_DATA").is_some();
        Self::packaged(profile, crate::needs_profile_scheme(custom))
    }

    pub(super) fn packaged(profile: &Path, scoped: bool) -> io::Result<Self> {
        let profile = checked_path(profile)?;
        if !scoped {
            return Ok(Self::new(BUNDLE.to_owned(), profile));
        }
        let mut key = Sha256::new();
        key.update(b"rust:packaged\0");
        key.update(profile.as_os_str().as_encoded_bytes());
        Self::scoped(key, profile)
    }

    pub fn worktree(repo: &Path, profile: &Path) -> io::Result<Self> {
        let repo = checked_path(repo)?;
        let root = repo.to_str().ok_or_else(invalid)?;
        let profile = checked_path(profile)?;
        let worktree = hex::encode(&Sha256::digest(root)[..WORKTREE_BYTES]);
        let default = repo.join("tmp").join("desktop").join(worktree);
        let mut key = Sha256::new();
        key.update(b"rust:");
        key.update(root);
        if profile != default.as_path() {
            key.update([0]);
            key.update(profile.as_os_str().as_encoded_bytes());
        }
        Self::scoped(key, profile)
    }

    fn scoped(key: Sha256, profile: &Path) -> io::Result<Self> {
        let digest = key.finalize();
        let scheme = format!("{PREFIX}{}", hex::encode(&digest[..SCHEME_BYTES]));
        if scheme == BUNDLE {
            return Err(invalid());
        }
        Ok(Self::new(scheme, profile))
    }

    fn new(scheme: String, profile: &Path) -> Self {
        let digest = Sha256::digest(profile.as_os_str().as_encoded_bytes());
        Self {
            scheme,
            profile: hex::encode(&digest[..PROFILE_BYTES]),
        }
    }

    pub fn scheme(&self) -> &str {
        &self.scheme
    }

    pub fn classify(&self, url: &str) -> Option<Kind> {
        link::classify(url, &self.scheme)
    }
}

fn checked_path(path: &Path) -> io::Result<&Path> {
    if !path.is_absolute()
        || path.as_os_str().as_encoded_bytes().contains(&0)
        || path.components().any(|part| part == Component::ParentDir)
    {
        return Err(invalid());
    }
    Ok(path.components().as_path())
}

impl Launch {
    pub fn parse(args: impl IntoIterator<Item = OsString>) -> io::Result<Option<Self>> {
        let mut args = args.into_iter();
        if args.next().as_deref() != Some(FLAG.as_ref()) {
            return Ok(None);
        }
        let mut next = || {
            args.next()
                .and_then(|s| s.into_string().ok())
                .ok_or_else(invalid)
        };
        let scheme = next()?;
        let profile = next()?;
        let url = next()?;
        if args.next().is_some()
            || !link::rust_scheme(&scheme)
            || !link::lower_hex(&profile, PROFILE_BYTES * 2)
        {
            return Err(invalid());
        }

        let target = Callbacks { scheme, profile };
        target.classify(&url).ok_or_else(invalid)?;
        Ok(Some(Self { target, url }))
    }
}

pub(super) fn invalid() -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, "Invalid Codevisor callback")
}
