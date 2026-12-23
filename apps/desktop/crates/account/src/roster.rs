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
    ephemeral: Option<Sandbox>,
    #[serde(flatten)]
    pub target: Target,
}

#[derive(Clone, Deserialize, Eq, PartialEq)]
struct Sandbox {}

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

    /// Pins cover the full authenticated roster, including temporary sandboxes.
    #[cfg(feature = "relay")]
    pub fn registrations(&self) -> impl Iterator<Item = &Machine> {
        self.0.values()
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
                if self.0.get(machine.id()) == Some(&machine) {
                    return false;
                }
                self.0.insert(machine.id().to_owned(), machine);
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
    Presence(Machine),
    Remove(String),
    Offline(String),
}
