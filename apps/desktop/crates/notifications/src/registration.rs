use super::ProfileId;
use windows::core::{HRESULT, HSTRING, Result};
use windows_registry::{CURRENT_USER, Key, Transaction, Value};

const APPLICATIONS: &str = r"Software\Classes\AppUserModelId";
const DISPLAY_NAME: &str = "DisplayName";
const OWNER: &str = "CodevisorRustProfile";
const KEY_NOT_FOUND: HRESULT = HRESULT::from_win32(2);
const PATH_NOT_FOUND: HRESULT = HRESULT::from_win32(3);
const DELETE: u32 = 0x0001_0000;

pub(super) struct Registration {
    id: String,
}

impl Registration {
    pub fn new(profile: ProfileId) -> Self {
        Self {
            id: profile.app_id(),
        }
    }

    pub fn app_id(&self) -> HSTRING {
        self.id.as_str().into()
    }

    pub fn register(&self) -> Result<bool> {
        if let Some(key) = self.open()? {
            return self.owns(&key);
        }
        let transaction = Transaction::new()?;
        let key = CURRENT_USER
            .options()
            .read()
            .write()
            .transaction(&transaction)
            .create()
            .open(self.path())?;
        if key.keys()?.next().is_some() || key.values()?.next().is_some() {
            return Ok(false);
        }
        for (name, value) in self.values() {
            key.set_value(name, &value)?;
        }
        drop(key);
        transaction.commit()?;
        Ok(true)
    }

    pub fn registered(&self) -> Result<bool> {
        match self.open()? {
            Some(key) => self.owns(&key),
            None => Ok(false),
        }
    }

    pub fn unregister(&self) -> Result<()> {
        let transaction = Transaction::new()?;
        let applications = CURRENT_USER
            .options()
            .read()
            .write()
            .access(DELETE)
            .transaction(&transaction)
            .open(APPLICATIONS)?;
        let key = applications
            .options()
            .read()
            .transaction(&transaction)
            .open(&self.id)?;
        if !self.owns(&key)? {
            return Ok(());
        }
        drop(key);
        applications.remove_tree(&self.id)?;
        transaction.commit()
    }

    fn path(&self) -> String {
        format!(r"{APPLICATIONS}\{}", self.id)
    }

    fn open(&self) -> Result<Option<Key>> {
        match CURRENT_USER.open(self.path()) {
            Ok(key) => Ok(Some(key)),
            Err(error) if matches!(error.code(), KEY_NOT_FOUND | PATH_NOT_FOUND) => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn values(&self) -> [(&'static str, Value); 2] {
        [
            (DISPLAY_NAME, Value::from("Codevisor")),
            (OWNER, Value::from(self.id.as_str())),
        ]
    }

    fn owns(&self, key: &Key) -> Result<bool> {
        Ok(key.keys()?.next().is_none() && self.matches(key.values()?))
    }

    fn matches(&self, values: impl Iterator<Item = (String, Value)>) -> bool {
        let expected = self.values();
        let actual: Vec<_> = values.take(expected.len() + 1).collect();
        actual.len() == expected.len()
            && expected
                .into_iter()
                .all(|(name, value)| actual.contains(&(name.to_owned(), value)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Profile;
    use std::path::Path;

    #[test]
    fn only_the_intact_registration_for_this_profile_is_owned() {
        let profile = Profile::new(Path::new(r"C:\worktrees\one\profile")).id;
        let other = Profile::new(Path::new(r"C:\worktrees\two\profile")).id;
        let registration = Registration::new(profile);
        assert_ne!(registration.path(), Registration::new(other).path());
        assert!(!registration.path().contains("worktrees"));
        assert!(registration.app_id().len() <= 128);
        let display = ("DisplayName".to_owned(), Value::from("Codevisor"));
        let owner = (
            "CodevisorRustProfile".to_owned(),
            Value::from(profile.app_id().as_str()),
        );
        assert!(registration.matches([owner.clone(), display.clone()].into_iter()));
        assert!(!registration.matches([display.clone()].into_iter()));
        assert!(!Registration::new(other).matches([display.clone(), owner.clone()].into_iter()));
        let edited = ("DisplayName".to_owned(), Value::from("Other"));
        assert!(!registration.matches([edited, owner.clone()].into_iter()));
        let extra = ("IconUri".to_owned(), Value::from("custom.ico"));
        assert!(!registration.matches([display, owner, extra].into_iter()));
    }
}
