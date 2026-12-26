mod key;
mod previews;
pub use previews::PreviewCipher;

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
    Cloud,
    Device,
    Direct,
}

#[derive(Clone)]
pub struct Store {
    profile: Profile,
    #[cfg(target_os = "macos")]
    legacy: Option<Profile>,
    backend: Arc<Mutex<Backend>>,
}

impl Store {
    pub fn new(profile_dir: &Path) -> Self {
        Self {
            profile: Profile::new(profile_dir),
            #[cfg(target_os = "macos")]
            legacy: Profile::legacy_alias(profile_dir),
            backend: Arc::default(),
        }
    }

    pub async fn get(&self, kind: Kind, origin: &str) -> Result<Option<String>> {
        let key = self.profile.key(kind, origin)?;
        let bytes = self.execute(key, Operation::Get).await?;
        #[cfg(target_os = "macos")]
        let bytes = match (&self.legacy, bytes) {
            (Some(legacy), None) => {
                self.execute(legacy.key(kind, origin)?, Operation::Get)
                    .await?
            }
            (_, found) => found,
        };
        let Some(bytes) = bytes else {
            return Ok(None);
        };
        let secret = std::str::from_utf8(&bytes)
            .map_err(|_| anyhow!("The saved credential is not valid UTF-8"))?;
        Ok(Some(secret.to_owned()))
    }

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

    pub async fn delete(&self, kind: Kind, origin: &str) -> Result<()> {
        let key = self.profile.key(kind, origin)?;
        let current = self.execute(key, Operation::Delete).await;
        #[cfg(target_os = "macos")]
        if let Some(legacy) = &self.legacy {
            self.execute(legacy.key(kind, origin)?, Operation::Delete)
                .await?;
        }
        current.map(|_| ())
    }

    async fn execute(&self, key: Key, operation: Operation) -> Result<Option<Secret>> {
        let (action, missing_ok) = match operation {
            Operation::Get => ("read", true),
            Operation::Set(_) => ("save", false),
            Operation::Delete => ("delete", true),
        };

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
