use serde::{Deserialize, Deserializer, de::Error};
use std::collections::HashSet;

#[derive(Deserialize)]
struct Reply {
    machines: Vec<Machine>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Machine {
    id: String,
    name: String,
    online: bool,
    is_current: bool,
    #[serde(default, deserialize_with = "sandbox")]
    ephemeral: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sandbox {
    provider: String,
    owner_device_id: String,
}

pub(super) fn persistent_count(bytes: &[u8], server: &str) -> Option<usize> {
    let Reply { machines } = serde_json::from_slice(bytes).ok()?;
    let mut current = machines.iter().filter(|machine| machine.is_current);
    let local = current.next()?;
    if current.next().is_some() || local.id != server || !local.online || local.ephemeral {
        return None;
    }

    let mut ids = HashSet::new();
    let mut count = 0;
    for machine in machines {
        if !machine.valid() || !ids.insert(machine.id.to_ascii_lowercase()) {
            return None;
        }
        if !machine.ephemeral {
            count += 1;
        }
    }
    Some(count)
}

impl Machine {
    fn valid(&self) -> bool {
        let id = if self.is_current {
            self.id.as_str()
        } else {
            self.id.strip_prefix("cloud:").unwrap_or(&self.id)
        };
        valid_id(id) && !self.name.trim().is_empty() && !self.name.contains(char::is_control)
    }
}

fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..")
        && !id.contains(char::is_whitespace)
        && !id.contains(char::is_control)
        && !id.contains(['|', '/', '\\', ':'])
}

fn sandbox<'de, D: Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
    let origin = Sandbox::deserialize(deserializer)?;
    if !valid_id(&origin.owner_device_id) || origin.provider.trim().is_empty() {
        return Err(D::Error::custom("Invalid sandbox origin"));
    }
    Ok(true)
}
