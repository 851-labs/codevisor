mod issue;

use super::*;
pub(super) use issue::Service;
use std::collections::{BTreeMap, HashSet};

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
        (crate::routes::valid_id(&self.id)
            && !self.id.to_ascii_lowercase().starts_with("cloud:")
            && !self.id.contains('|'))
        .then_some(&self.id)
    }
}

pub(super) fn unique_machines(machines: &[Machine]) -> bool {
    let mut ids = HashSet::new();
    machines.iter().filter(|machine| machine.is_current).count() <= 1
        && machines
            .iter()
            .all(|machine| ids.insert(machine.id.to_ascii_lowercase()))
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

#[derive(Deserialize)]
struct Entries {
    entries: Vec<Entry>,
}

#[derive(Default, Deserialize)]
#[serde(from = "Entries")]
struct Readiness(BTreeMap<String, Value>);

impl From<Entries> for Readiness {
    fn from(entries: Entries) -> Self {
        let mut unique = BTreeMap::new();
        for entry in entries.entries {
            unique
                .entry(entry.key.to_ascii_lowercase())
                .and_modify(|slot| *slot = None)
                .or_insert(Some(entry));
        }
        Self(
            unique
                .into_values()
                .flatten()
                .filter(|entry| !entry.deleted)
                .map(|entry| (entry.key, entry.value))
                .collect(),
        )
    }
}

#[derive(Deserialize)]
struct Entry {
    key: String,
    #[serde(default)]
    value: Value,
    #[serde(default)]
    deleted: bool,
}

pub(super) struct Fleet {
    pub machines: Vec<Machine>,
    pub single_machine: bool,
    reports: Readiness,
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
    pub async fn load(client: &Client, service: Service) -> Self {
        let ((machines, single), reports) =
            tokio::join!(roster(client), client.get::<Readiness>(service.readiness()));
        Self::new(machines, single, reports.unwrap_or_default())
    }

    fn new(mut machines: Vec<Machine>, single_machine: bool, readiness: Readiness) -> Self {
        if !unique_machines(&machines) {
            machines.clear();
        }
        machines.sort_by_cached_key(|m| (!m.is_current, m.name.to_lowercase()));
        Self {
            machines,
            single_machine,
            reports: readiness,
        }
    }

    pub fn harness(&self, machine: &Machine, id: &str) -> Option<&Value> {
        Service::Harness.current(&self.reports, machine.sync_key()?, id)
    }

    pub fn plugin(&self, machine: &Machine, name: &str) -> Option<&Value> {
        Service::Plugin.current(&self.reports, machine.sync_key()?, name)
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

    #[test]
    fn ambiguous_readiness_never_selects_an_arbitrary_machine_or_service() {
        let machine = Machine {
            id: "mac".into(),
            name: "Mac".into(),
            online: true,
            is_current: true,
        };
        let first = json!({"key":"mac","value":{"harnesses":[{"id":"cli","state":"blocked"}]}});
        let later = json!({"key":"mac","value":{"harnesses":[{"id":"cli","state":"ready"}]}});
        let db = |entries: Value| {
            Fleet::new(
                vec![],
                false,
                serde_json::from_value(json!({"entries":entries})).unwrap(),
            )
        };
        assert!(db(json!([first, later])).harness(&machine, "cli").is_none());
        let alias = json!({"key":"Mac","value":later["value"]});
        assert!(db(json!([first, alias])).harness(&machine, "cli").is_none());
        let duplicates = json!({"key":"mac","value":{"servers":[{"name":"M"},{"name":"M"}]}});
        assert!(db(json!([duplicates])).plugin(&machine, "M").is_none());
    }
}
