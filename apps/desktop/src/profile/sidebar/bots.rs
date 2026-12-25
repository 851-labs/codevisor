use super::{Owner, Route};
use desktop_account::{MachineAccess, SandboxDevice};
use desktop_machines::WorkspaceSandbox;
mod guests;
use desktop_bots::{BotMachine, ConnectBot, SavedBots};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
#[cfg(test)]
mod tests;

#[derive(Clone, Default, Serialize, Deserialize)]
pub(crate) struct BotLists(Arc<Vec<Stored>>);

#[derive(Clone, Serialize, Deserialize)]
struct Stored {
    owner: Owner,
    key: Option<String>,
    list: SavedBots,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sandbox: Option<SandboxDevice>,
}

pub(crate) struct BotAccess<'a> {
    pub account: Option<&'a str>,
    pub access: Option<&'a MachineAccess>,
    pub connected: &'a [&'a Owner],
    pub sandboxes: &'a [WorkspaceSandbox],
}

impl BotAccess<'_> {
    fn key(&self, owner: &Owner) -> Option<&str> {
        let Route::Relay { account, device } = &owner.route else {
            return None;
        };
        let access = self.access?;
        if self.account != Some(account.as_str())
            || account.is_empty()
            || device.is_empty()
            || access.local_device_id.as_ref() == Some(device)
            || access.changed_keys.contains(device)
        {
            return None;
        }
        access
            .verified_keys
            .get(device)
            .map(String::as_str)
            .filter(|key| !key.is_empty())
    }

    fn connection(&self, owner: &Owner) -> Option<BotMachine> {
        let Route::Relay { account, device } = &owner.route else {
            return None;
        };
        let access = self.access?;
        if !access.connectable.contains(device)
            || access.sandboxes.contains_key(device)
            || self.connected.contains(&owner)
        {
            return None;
        }
        Some(BotMachine {
            account: account.clone(),
            device: device.clone(),
            verified_key: self.key(owner)?.to_owned(),
            sandbox: None,
        })
    }

    fn accepts(&self, saved: &Stored, home: &Owner) -> bool {
        let owner = &saved.owner;
        if !owner.matches_bots(&saved.list) || saved.list.is_empty() {
            return false;
        }
        if home.direct_origin().is_some() || owner.direct_origin().is_some() {
            return owner == home && saved.key.is_none();
        }
        if !self.connected.contains(&home) {
            return false;
        }
        if let Some(device) = owner.device() {
            if saved.key.is_none() || self.key(owner) != saved.key.as_deref() {
                return false;
            }
            if self
                .connected
                .iter()
                .any(|other| other.device() == Some(device) && *other != owner)
            {
                return false;
            }
            if self.sandbox(owner) != saved.sandbox.as_ref() {
                return false;
            }
        } else if !self.connected.contains(&owner) || saved.key.is_some() {
            return false;
        }
        !self
            .connected
            .iter()
            .any(|other| *other != owner && other.server.eq_ignore_ascii_case(&owner.server))
    }
}

impl Owner {
    pub fn matches_bot_machine(&self, request: &ConnectBot) -> bool {
        self.runner.is_none()
            && self.server == request.server
            && self.instance.as_ref() == Some(&request.installation)
            && matches!(&self.route, Route::Relay{account,device} if *account==request.machine.account && *device==request.machine.device)
    }

    fn matches_bots(&self, list: &SavedBots) -> bool {
        self.runner.is_none()
            && self.server == list.server
            && self.instance.as_ref() == Some(&list.installation)
            && list.valid()
    }
}

impl BotLists {
    fn unique<'a>(&'a self, home: &Owner, scope: &BotAccess<'_>) -> Vec<&'a Stored> {
        let mut lists: Vec<_> = self
            .0
            .iter()
            .filter(|saved| scope.accepts(saved, home))
            .collect();
        lists.sort_by_key(|saved| {
            (
                saved.owner != *home,
                saved.owner.server.to_ascii_lowercase(),
            )
        });
        lists
            .iter()
            .copied()
            .filter(|saved| {
                lists
                    .iter()
                    .filter(|other| {
                        other.owner.server.eq_ignore_ascii_case(&saved.owner.server)
                            || other.owner.route == saved.owner.route
                    })
                    .count()
                    == 1
            })
            .collect()
    }

    pub fn for_desk(&self, home: &Owner, scope: &BotAccess<'_>) -> Vec<SavedBots> {
        self.unique(home, scope)
            .into_iter()
            .filter_map(|s| {
                if s.sandbox.is_some() && !scope.connected.contains(&&s.owner) {
                    return scope.guest_list(s);
                }
                Some(match scope.connection(&s.owner) {
                    Some(machine) => s.list.clone().with_connection(machine),
                    None => s.list.clone(),
                })
            })
            .collect()
    }

    pub fn replace(&mut self, owner: &Owner, list: &SavedBots, scope: &BotAccess<'_>) -> bool {
        if !owner.matches_bots(list)
            || (owner.direct_origin().is_none() && !scope.connected.contains(&owner))
        {
            return false;
        }
        let key = scope.key(owner);
        let sandbox = scope.sandbox(owner);
        if owner.device().is_some() && key.is_none() {
            return false;
        }
        let mut previous = self
            .0
            .iter()
            .filter(|record| record.owner.route == owner.route);
        if let Some(saved) = previous.next() {
            if saved.owner == *owner
                && saved.key.as_deref() == key
                && saved.sandbox.as_ref() == sandbox
                && saved.list == *list
                && previous.next().is_none()
            {
                return false;
            }
        } else if list.is_empty() {
            return false;
        }
        let records = Arc::make_mut(&mut self.0);
        records.retain(|record| record.owner.route != owner.route);
        if !list.is_empty() {
            records.push(Stored {
                owner: owner.clone(),
                key: key.map(str::to_owned),
                list: list.clone(),
                sandbox: sandbox.cloned(),
            });
        }
        true
    }

    pub fn forget_replaced(&mut self, current: &Owner) -> bool {
        self.remove(|owner| owner.route == current.route && owner != current)
    }

    pub fn remove(&mut self, predicate: impl Fn(&Owner) -> bool) -> bool {
        if !self.0.iter().any(|record| predicate(&record.owner)) {
            return false;
        }
        Arc::make_mut(&mut self.0).retain(|record| !predicate(&record.owner));
        true
    }
}
