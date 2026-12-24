use super::*;
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Machine {
    pub id: String,
    pub name: String,
    pub online: bool,
    pub is_current: bool,
}

impl Machine {
    pub fn sync_key(&self) -> Option<&str> {
        (!self.id.is_empty() && !self.id.starts_with("cloud:") && !self.id.contains('|'))
            .then_some(&self.id)
    }
}

#[derive(Deserialize)]
pub(super) struct Roster {
    pub machines: Vec<Machine>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Discovery {
    server_id: String,
    name: String,
}

#[derive(Default, Deserialize)]
struct Readiness {
    entries: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    key: String,
    value: Value,
    #[serde(default)]
    deleted: bool,
}

pub(super) struct Fleet {
    pub machines: Vec<Machine>,
    pub single_machine: bool,
    reports: BTreeMap<String, Value>,
}

async fn roster(client: &Client) -> (Vec<Machine>, bool) {
    if let Ok(roster) = client.get::<Roster>("/v1/machines").await {
        let single = matches!(roster.machines.as_slice(), [machine] if machine.is_current);
        return (roster.machines, single);
    }
    let Ok(server) = client.get::<Discovery>("/v1/discovery").await else {
        return (vec![], false);
    };
    (
        vec![Machine {
            id: server.server_id,
            name: server.name,
            online: true,
            is_current: true,
        }],
        false,
    )
}

impl Fleet {
    pub async fn load(client: &Client, path: &'static str) -> Self {
        let ((machines, single), reports) =
            tokio::join!(roster(client), client.get::<Readiness>(path));
        Self::new(machines, single, reports.unwrap_or_default())
    }

    fn new(mut machines: Vec<Machine>, single_machine: bool, readiness: Readiness) -> Self {
        machines.sort_by_cached_key(|m| (!m.is_current, m.name.to_lowercase()));
        let reports = readiness
            .entries
            .into_iter()
            .filter(|entry| !entry.deleted)
            .map(|entry| (entry.key, entry.value))
            .collect();
        Self {
            machines,
            single_machine,
            reports,
        }
    }

    pub fn harness(&self, machine: &Machine, id: &str) -> Option<&Value> {
        self.reports.get(machine.sync_key()?)?["harnesses"]
            .as_array()?
            .iter()
            .find(|row| row["id"] == id)
    }

    pub fn plugin(&self, machine: &Machine, name: &str) -> Option<&Value> {
        self.reports.get(machine.sync_key()?)?["servers"]
            .as_array()?
            .iter()
            .find(|row| row["name"] == name)
    }

    pub fn uninstall_targets(&self, id: &str) -> Vec<&str> {
        self.machines
            .iter()
            .filter_map(|machine| {
                let h = self.harness(machine, id)?;
                let can_remove = h["canUninstall"]
                    .as_bool()
                    .or_else(|| h["installed"].as_bool())?;
                can_remove.then_some(machine.name.as_str())
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uninstall_preview_only_includes_eligible_registered_machines_with_current_reports() {
        let machines =
            ["old", "refused", "eligible", "legacy", "cloud:unknown"].map(|id| Machine {
                id: id.into(),
                name: id.into(),
                is_current: false,
                online: false,
            });
        let report = |key: &str, eligible: Option<bool>, deleted: bool| {
            json!({
                "key":key,"deleted":deleted,"value":{"harnesses":[
                    {"id":"tool","installed":true,"canUninstall":eligible}
                ]}
            })
        };
        let readiness = serde_json::from_value(json!({"entries":[
            report("old",Some(true),true), report("refused",Some(false),false),
            report("eligible",Some(true),false),report("legacy",None,false),
            report("disconnected",Some(true),false), report("cloud:unknown",Some(true),false)
        ]}))
        .unwrap();
        let fleet = Fleet::new(Vec::from(machines), false, readiness);
        assert_eq!(fleet.uninstall_targets("tool"), ["eligible", "legacy"]);
        assert!(fleet.uninstall_targets("other").is_empty());
    }
}
