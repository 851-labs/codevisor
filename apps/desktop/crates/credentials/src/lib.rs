mod key;

#[cfg(not(test))]
#[cfg_attr(target_os = "linux", path = "linux.rs")]
#[cfg_attr(target_os = "macos", path = "macos.rs")]
#[cfg_attr(windows, path = "windows.rs")]
mod platform;

#[cfg(test)]
mod tests;

use anyhow::{Result, anyhow};
use key::{Key, Profile};
use std::{path::Path, sync::Arc};
#[cfg(test)]
use tests::Backend;
use tokio::sync::Mutex;
#[cfg(windows)]
use windows_sys::Win32::Security::Credentials::CRED_MAX_CREDENTIAL_BLOB_SIZE;
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// A Cloud session. HTTP is allowed only for local development endpoints.
    Cloud,
    /// A per-profile Cloud device identity. Never removed by ordinary sign-out.
    Device,
    /// A direct server token. Remote connections require HTTPS.
    Direct,
}

/// Create once per profile. Clones share the same queue for saves and sign-outs.
#[derive(Clone)]
pub struct Store {
    profile: Profile,
    backend: Arc<Mutex<Backend>>,
}

impl Store {
    /// Derives the profile scope without opening the system credential store.
    pub fn new(profile_dir: &Path) -> Self {
        Self {
            profile: Profile::new(profile_dir),
            backend: Arc::default(),
        }
    }

    /// Returns `None` only for a missing entry. The caller owns the returned secret.
    pub async fn get(&self, kind: Kind, origin: &str) -> Result<Option<String>> {
        let key = self.profile.key(kind, origin)?;
        let Some(bytes) = self.execute(key, Operation::Get).await? else {
            return Ok(None);
        };
        let secret = std::str::from_utf8(&bytes)
            .map_err(|_| anyhow!("The saved credential is not valid UTF-8"))?;
        Ok(Some(secret.to_owned()))
    }

    /// Creates or replaces one credential, preserving its exact UTF-8 bytes.
    pub async fn set(&self, kind: Kind, origin: &str, secret: &str) -> Result<()> {
        let key = self.profile.key(kind, origin)?;
        #[cfg(windows)]
        anyhow::ensure!(
            secret.len() <= CRED_MAX_CREDENTIAL_BLOB_SIZE as usize,
            "The credential exceeds the Windows Credential Manager size limit"
        );

        let bytes = Secret::new(secret.as_bytes().to_vec());
        self.execute(key, Operation::Set(bytes)).await?;
        Ok(())
    }

    /// Succeeds if the credential is already absent.
    pub async fn delete(&self, kind: Kind, origin: &str) -> Result<()> {
        let key = self.profile.key(kind, origin)?;
        self.execute(key, Operation::Delete).await?;
        Ok(())
    }

    async fn execute(&self, key: Key, operation: Operation) -> Result<Option<Secret>> {
        let (action, missing_ok) = match operation {
            Operation::Get => ("read", true),
            Operation::Set(_) => ("save", false),
            Operation::Delete => ("delete", true),
        };

        // Take the FIFO lock before dispatch. An in-flight save must finish before sign-out,
        // even if the caller drops its future while the native store is busy.
        let mut backend = self.backend.clone().lock_owned().await;
        let result = blocking::unblock(move || backend.execute(key, operation)).await;

        match result {
            Ok(value) => Ok(value),
            Err(Failure::Missing) if missing_ok => Ok(None),
            Err(_) => Err(anyhow!(
                "Could not {action} the credential in the system store"
            )),
        }
    }
}

#[cfg(not(test))]
#[derive(Default)]
struct Backend;

type Secret = Zeroizing<Vec<u8>>;
type Reply = Result<Option<Secret>, Failure>;

enum Operation {
    Get,
    Set(Secret),
    Delete,
}

enum Failure {
    Missing,
    Unavailable,
}
