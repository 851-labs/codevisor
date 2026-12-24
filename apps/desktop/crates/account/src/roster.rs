use serde::Deserialize;
use std::collections::BTreeMap;

#[cfg(feature = "relay")]
pub(crate) use desktop_relay::Machine as Target;

#[cfg(not(feature = "relay"))]
#[derive(Clone, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Target {
    pub device_id: String,
    pub online: bool,
}

#[derive(Clone, Deserialize, Eq, PartialEq)]
pub(crate) struct Machine {
    pub name: String,
    pub icon: Option<String>,
    pub ephemeral: Option<Sandbox>,
    #[serde(flatten)]
    pub target: Target,
}

#[derive(Clone, Deserialize, serde::Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Sandbox {
    pub provider: String,
    pub owner_device_id: String,
}

#[cfg(feature = "relay")]
impl Sandbox {
    pub(crate) fn cloud_owned(&self) -> bool {
        self.owner_device_id == "codevisor-cloud"
    }

    fn valid(&self, roster: &Roster) -> bool {
        (1..=32).contains(&self.provider.len())
            && self
                .provider
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            && (self.cloud_owned() || roster.get(&self.owner_device_id).is_some())
    }
}

impl Machine {
    pub fn id(&self) -> &str {
        &self.target.device_id
    }
}

#[derive(Default, Deserialize, Eq, PartialEq)]
#[serde(try_from = "Vec<Machine>")]
pub(crate) struct Roster(BTreeMap<String, Machine>);

impl TryFrom<Vec<Machine>> for Roster {
    type Error = &'static str;
    fn try_from(machines: Vec<Machine>) -> std::result::Result<Self, Self::Error> {
        let mut roster = Self::default();
        for machine in machines {
            if machine.id().trim().is_empty()
                || roster.0.insert(machine.id().to_owned(), machine).is_some()
            {
                return Err("Invalid Cloud device ID");
            }
        }
        Ok(roster)
    }
}

impl Roster {
    pub fn get(&self, id: &str) -> Option<&Machine> {
        self.0.get(id).filter(|m| m.ephemeral.is_none())
    }

    pub fn machines(&self) -> impl Iterator<Item = &Machine> {
        self.0.values().filter(|m| m.ephemeral.is_none())
    }

    #[cfg(feature = "relay")]
    fn valid_registration(&self, machine: &Machine) -> bool {
        machine
            .ephemeral
            .as_ref()
            .is_none_or(|origin| origin.valid(self))
    }

    #[cfg(feature = "relay")]
    pub fn registration(&self, id: &str) -> Option<&Machine> {
        self.0.get(id).filter(|m| self.valid_registration(m))
    }

    #[cfg(feature = "relay")]
    pub fn registrations(&self) -> impl Iterator<Item = &Machine> {
        self.0.values().filter(|m| self.valid_registration(m))
    }

    pub fn apply(&mut self, change: Change) -> bool {
        match change {
            Change::Replace(next) => {
                if *self == next {
                    return false;
                }
                *self = next;
                true
            }
            Change::Presence(machine) => {
                if self.0.get(machine.id()) == Some(machine.as_ref()) {
                    return false;
                }
                self.0.insert(machine.id().to_owned(), *machine);
                true
            }
            Change::Remove(id) => self.0.remove(&id).is_some(),
            Change::Offline(id) => {
                let Some(machine) = self.0.get_mut(&id) else {
                    return false;
                };
                std::mem::take(&mut machine.target.online)
            }
        }
    }
}

pub(crate) enum Change {
    Replace(Roster),
    Presence(Box<Machine>),
    Remove(String),
    Offline(String),
}
