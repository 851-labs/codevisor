use crate::profile::sidebar::{Owner, Route};
use desktop_account::MachineAccess;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Access {
    owner: Owner,
    proof: Proof,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
enum Proof {
    Development,
    Packaged,
    Remembered(Uuid),
    Relay(String),
}

impl Access {
    pub(super) fn remembered(&self, origin: &str, id: Uuid) -> bool {
        self.owner.direct_origin() == Some(origin) && self.proof == Proof::Remembered(id)
    }

    pub(super) fn verified(
        owner: &Owner,
        server: Option<&str>,
        remembered: Option<Uuid>,
        machines: Option<&MachineAccess>,
    ) -> Option<Self> {
        if owner.runner_sandbox().is_some()
            || owner.server.trim().is_empty()
            || server != Some(&owner.server)
        {
            return None;
        }
        owner.instance()?;
        let proof = match &owner.route {
            Route::Development => Proof::Development,
            Route::Packaged => Proof::Packaged,
            Route::Direct(origin) if !origin.is_empty() => {
                Proof::Remembered(remembered.filter(|id| !id.is_nil())?)
            }
            Route::Relay { account, device } if !account.is_empty() && !device.is_empty() => {
                let roster = machines?;
                if roster.local_device_id.as_ref() == Some(device)
                    || roster.changed_keys.contains(device)
                    || roster.sandboxes.contains_key(device)
                {
                    return None;
                }
                Proof::Relay(
                    roster
                        .verified_keys
                        .get(device)
                        .filter(|key| !key.is_empty())?
                        .clone(),
                )
            }
            _ => return None,
        };
        Some(Self {
            owner: owner.clone(),
            proof,
        })
    }
}

pub(super) enum Change {
    Session(Access, Option<String>),
    Direct(String),
    Device(String),
    Owner(Owner),
    Replaced(Access),
}

impl Change {
    pub(super) fn removes(&self, access: &Access, session: &str) -> bool {
        match self {
            Self::Session(target, chat) => {
                access == target && chat.as_deref().is_none_or(|value| value == session)
            }
            Self::Direct(origin) => access.owner.direct_origin() == Some(origin),
            Self::Device(device) => access.owner.device() == Some(device),
            Self::Owner(owner) => &access.owner == owner,
            Self::Replaced(current) => {
                access != current && access.owner.route == current.owner.route
            }
        }
    }
}
