use desktop_account::MachineAccess;
use desktop_machines::WorkspaceGuest;

#[derive(Debug, PartialEq, Eq)]
pub(in crate::shell::machines) enum Decision {
    Denied,
    Syncing,
    Verified,
}

pub(in crate::shell::machines) struct GuestProof<'a> {
    pub device: &'a str,
    pub provider: &'a str,
    pub owner: &'a str,
    pub key: &'a str,
    pub fingerprint: Option<&'a str>,
}

impl<'a> GuestProof<'a> {
    pub fn for_workspace(guest: &'a WorkspaceGuest, fingerprint: Option<&'a str>) -> Self {
        Self {
            device: &guest.device,
            provider: &guest.provider,
            owner: &guest.owner_device,
            key: &guest.public_key,
            fingerprint,
        }
    }

    pub fn check(&self, access: Option<&MachineAccess>, current: Option<&str>) -> Decision {
        if self.key.is_empty() || current.is_some_and(|key| key != self.key) {
            return Decision::Denied;
        }
        let Some(access) = access else {
            return Decision::Syncing;
        };
        let origin = access.sandboxes.get(self.device);
        if access.local_device_id.as_deref() == Some(self.device)
            || access.changed_keys.contains(self.device)
            || origin.is_some_and(|origin| {
                origin.provider != self.provider || origin.owner_device_id != self.owner
            })
        {
            return Decision::Denied;
        }
        let Some(pin) = access.verified_keys.get(self.device) else {
            return Decision::Syncing;
        };
        if pin.is_empty()
            || self.fingerprint.is_some_and(|expected| pin != expected)
            || origin.is_none()
        {
            return Decision::Denied;
        }
        if current.is_some() {
            Decision::Verified
        } else {
            Decision::Syncing
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use desktop_account::SandboxDevice;

    #[test]
    fn a_delayed_registration_does_not_reauthorize_stale_keys_or_a_new_owner() {
        let mut access = MachineAccess::default();
        let check = GuestProof {
            device: "guest",
            owner: "host",
            provider: "tart",
            key: "key",
            fingerprint: Some("pin"),
        };
        assert_eq!(check.check(None, Some("key")), Decision::Syncing);
        assert_eq!(check.check(None, Some("different")), Decision::Denied);
        access.sandboxes.insert(
            "guest".into(),
            SandboxDevice {
                provider: "tart".into(),
                owner_device_id: "changed".into(),
            },
        );
        assert_eq!(check.check(Some(&access), Some("key")), Decision::Denied);
        access.sandboxes.get_mut("guest").unwrap().owner_device_id = "host".into();
        assert_eq!(check.check(Some(&access), Some("key")), Decision::Syncing);
        access.verified_keys.insert("guest".into(), "wrong".into());
        assert_eq!(check.check(Some(&access), Some("key")), Decision::Denied);
        access.verified_keys.insert("guest".into(), "pin".into());
        assert_eq!(check.check(Some(&access), Some("key")), Decision::Verified);
        access.changed_keys.insert("guest".into());
        assert_eq!(check.check(Some(&access), Some("key")), Decision::Denied);
    }
}
