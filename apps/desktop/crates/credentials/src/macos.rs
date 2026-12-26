use super::{Backend, Failure, Key, Operation, Reply, Secret};
use security_framework::os::macos::keychain::SecKeychain;
use security_framework::passwords::{
    PasswordOptions, delete_generic_password, generic_password, set_generic_password,
};
use security_framework_sys::base::errSecItemNotFound;

static KEYCHAIN_UI: std::sync::RwLock<()> = std::sync::RwLock::new(());

impl Backend {
    pub(super) fn execute(&mut self, key: Key, operation: Operation) -> Reply {
        if key.preview() {
            let _exclusive = KEYCHAIN_UI.write().map_err(|_| Failure::Unavailable)?;
            let _quiet = SecKeychain::user_interaction_allowed()
                .map_err(|_| Failure::Unavailable)?
                .then(SecKeychain::disable_user_interaction)
                .transpose()
                .map_err(|_| Failure::Unavailable)?;
            Self::perform(key, operation)
        } else {
            let _ordinary = KEYCHAIN_UI.read().map_err(|_| Failure::Unavailable)?;
            Self::perform(key, operation)
        }
    }

    fn perform(key: Key, operation: Operation) -> Reply {
        let service = key.service;
        let account = &key.account;
        match operation {
            Operation::Get => {
                generic_password(PasswordOptions::new_generic_password(service, account))
                    .map(|bytes| Some(Secret::new(bytes)))
            }
            Operation::Set(bytes) => set_generic_password(service, account, &bytes).map(|_| None),
            Operation::Delete => delete_generic_password(service, account).map(|_| None),
        }
        .map_err(|error| {
            if error.code() == errSecItemNotFound {
                Failure::Missing
            } else {
                Failure::Unavailable
            }
        })
    }
}
