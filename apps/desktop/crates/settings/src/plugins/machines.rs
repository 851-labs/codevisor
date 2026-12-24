use super::*;
use fleet::{Fleet, Machine};
use general::Synced;
use std::time::{SystemTime, UNIX_EPOCH};

const OVERLAYS: &str = "/v1/sync/mcp-overlays";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocalState {
    enabled: bool,
    machine_id: String,
}

pub(super) struct Availability {
    local: Option<LocalState>,
    fleet: Fleet,
    overlays: Option<Synced>,
}

impl Availability {
    pub async fn load(client: &Client, server: &Server) -> Self {
        let path = format!("{}/machine-state", server.path());
        let (local, fleet, overlays) = tokio::join!(
            client.get(&path),
            Fleet::load(client, "/v1/sync/mcp-readiness"),
            async {
                if server.builtin() {
                    None
                } else {
                    client.get(OVERLAYS).await.ok()
                }
            },
        );
        Self {
            local: local.ok(),
            fleet,
            overlays,
        }
    }

    pub fn enabled(&self, server: &Server) -> bool {
        server.enabled && self.local.as_ref().is_none_or(|m| m.enabled)
    }

    pub fn section(&self, ui: &Ui, server: &Server) -> Div {
        let mut rows = Vec::new();
        let multiple = !server.builtin() && !self.fleet.single_machine;
        if multiple {
            let global = Call::Patch(server.path(), json!({"enabled":!server.enabled})).save();
            rows.push(
                ui.line(
                    "Enabled across machines",
                    "This preserves individual preferences. To enable only one machine, use its switch below.",
                )
                .child(ui.toggle(
                    "enabled",
                    format!("Enable {} across machines", server.name),
                    server.enabled,
                    global,
                )),
            );
        }
        let current = self.fleet.machines.iter().find(|m| m.is_current);
        let label = current.map_or("Connected machine", |m| m.name.as_str());
        if let Some(local) = &self.local {
            let action = if multiple && !server.enabled {
                Change::start(server, &local.machine_id)
            } else if !multiple && local.enabled {
                Call::Patch(server.path(), json!({"enabled":false})).save()
            } else {
                Call::Put(
                    format!("{}/machine-state", server.path()),
                    json!({"enabled":!local.enabled}),
                )
                .save()
            };
            rows.push(
                ui.line(
                    label.to_owned(),
                    if ui.pane.client().is_some_and(Client::is_remote) {
                        "Connected"
                    } else {
                        "This computer"
                    },
                )
                .child(
                    ui.toggle(
                        "here",
                        format!("Enable {} on {label}", server.name),
                        local.enabled,
                        action,
                    )
                    .disabled(
                        ui.busy() || (multiple && !server.enabled && self.overlays.is_none()),
                    ),
                ),
            );
        } else {
            rows.push(
                ui.line(label.to_owned(), "Couldn’t load availability.")
                    .child(ui.button("retry-machine", "Retry", Action::new(SettingsPane::refresh))),
            );
        }
        for machine in self.fleet.machines.iter().filter(|m| !m.is_current) {
            if self
                .local
                .as_ref()
                .is_some_and(|l| l.machine_id == machine.id)
            {
                continue;
            }
            let report = self.fleet.plugin(machine, &server.name);
            if server.builtin() && report.is_none() {
                continue;
            }
            let status = if machine.online {
                machine_status(report)
            } else {
                "Offline"
            };
            let mut row = ui.line(machine.name.clone(), status);
            if !server.builtin()
                && let Some(key) = overlay_key(machine, &server.name)
                && let Some(overlays) = &self.overlays
            {
                let enabled = server.enabled && !disabled(overlays, &key);
                let change = if server.enabled {
                    Change::One {
                        key,
                        disable: enabled,
                    }
                    .action()
                } else {
                    Change::start(server, &machine.id)
                };
                row = row.child(
                    ui.toggle(
                        format!("machine-{}", machine.id),
                        format!("Enable {} on {}", server.name, machine.name),
                        enabled,
                        change,
                    )
                    .disabled(ui.busy() || !machine.online),
                );
            }
            rows.push(row);
        }
        if multiple && self.overlays.is_none() {
            rows.push(
                ui.line("Couldn’t load individual preferences", "")
                    .child(ui.button(
                        "retry-overlays",
                        "Retry",
                        Action::new(SettingsPane::refresh),
                    )),
            );
        }
        ui.section("Machines", rows)
    }
}

fn machine_status(report: Option<&Value>) -> &'static str {
    let Some(report) = report else {
        return "Syncing…";
    };
    match report["state"].as_str() {
        Some("ready") => "Ready",
        Some("connecting") => "Connecting…",
        Some("idle") => "Idle",
        Some("disabled") => "Off",
        Some("blocked") => match report["code"].as_str() {
            Some("needsSetup") => "Setup required",
            Some("needsAuthorization") => "Sign in required",
            Some("expired") => "Sign-in expired",
            Some("unavailable") => "Unavailable",
            _ => "Connection failed",
        },
        _ => "Syncing…",
    }
}

fn overlay_key(machine: &Machine, name: &str) -> Option<String> {
    Some(format!("enable|{}|{name}", machine.sync_key()?))
}

fn disabled(overlays: &Synced, key: &str) -> bool {
    overlays.get(key)["enabled"] == false
}

fn change(overlays: &Synced, key: &str, turn_off: bool, now: u64, device: &str) -> Value {
    let value = if turn_off {
        json!({"enabled":false})
    } else {
        Value::Null
    };
    let mut entry = overlays.entry(key, &value, now, device);
    if !turn_off {
        entry["deleted"] = json!(true);
    }
    entry
}

#[derive(Clone)]
enum Change {
    One {
        key: String,
        disable: bool,
    },
    Start {
        id: String,
        name: String,
        target: String,
    },
}

enum Applied {
    Yes,
    Conflict,
    NeedsIdentity,
    Incomplete,
}

fn only_on(machines: &[Machine], target: &str, name: &str) -> Option<Vec<(String, bool)>> {
    if !machines.iter().any(|m| m.is_current)
        || !machines.iter().any(|m| m.id == target && m.online)
    {
        return None;
    }
    machines
        .iter()
        .map(|machine| Some((overlay_key(machine, name)?, machine.id != target)))
        .collect()
}

impl Change {
    fn start(server: &Server, target: &str) -> Action {
        Self::Start {
            id: server.id.clone(),
            name: server.name.clone(),
            target: target.to_owned(),
        }
        .action()
    }

    fn action(self) -> Action {
        Action::with_client(move |pane, client, cx| {
            let change = self.clone();
            pane.run(cx, async move { change.apply(&client).await }, |pane, applied, cx| {
                pane.saved(cx);
                pane.message = match applied {
                    Applied::Yes => None,
                    Applied::Conflict => Some("Availability changed. Check the switches and try again.".into()),
                    Applied::NeedsIdentity => Some("Wait for the machines to report their identities and come online before enabling the plugin.".into()),
                    Applied::Incomplete => Some("Machine preferences were saved, but the plugin couldn’t be enabled. Check its status and try again.".into()),
                };
            });
        })
    }

    async fn apply(self, client: &Client) -> Result<Applied> {
        let (updates, enable) = match self {
            Self::One { key, disable } => (vec![(key, disable)], None),
            Self::Start { id, name, target } => {
                let (roster, servers) = tokio::try_join!(
                    client.get::<fleet::Roster>("/v1/machines"),
                    client.get::<Vec<Server>>("/v1/mcps"),
                )?;
                let Some(server) = servers
                    .iter()
                    .find(|s| s.id == id && s.name == name && !s.builtin() && !s.enabled)
                else {
                    return Ok(Applied::Conflict);
                };
                let Some(updates) = only_on(&roster.machines, &target, &name) else {
                    return Ok(Applied::NeedsIdentity);
                };
                (updates, Some(server.path()))
            }
        };
        let current: Synced = client.get(OVERLAYS).await?;
        let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis() as u64;
        let device = uuid::Uuid::new_v4().to_string();
        let entries: Vec<_> = updates
            .iter()
            .filter(|(key, disable)| disabled(&current, key) != *disable)
            .map(|(key, disable)| change(&current, key, *disable, now, &device))
            .collect();
        if !entries.is_empty() {
            let updated: Synced = client.put(OVERLAYS, &json!({"entries": entries})).await?;
            if updates
                .iter()
                .any(|(key, disable)| disabled(&updated, key) != *disable)
            {
                return Ok(Applied::Conflict);
            }
        }
        if let Some(path) = enable
            && !client
                .patch::<Server>(&path, &json!({"enabled":true}))
                .await
                .is_ok_and(|s| s.enabled)
        {
            return Ok(Applied::Incomplete);
        }
        Ok(Applied::Yes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enabling_one_machine_keeps_the_others_off_and_checks_every_identity() {
        let mut machines = ["current", "chosen", "offline"].map(|id| Machine {
            id: id.into(),
            name: id.into(),
            online: id != "offline",
            is_current: id == "current",
        });
        let updates = only_on(&machines, "chosen", "Tool").unwrap();
        assert_eq!(
            updates,
            [
                ("enable|current|Tool".to_owned(), true),
                ("enable|chosen|Tool".to_owned(), false),
                ("enable|offline|Tool".to_owned(), true),
            ]
        );
        assert!(only_on(&machines, "offline", "Tool").is_none());
        assert!(only_on(&machines, "missing", "Tool").is_none());
        machines[2].id = "cloud:unknown".into();
        assert!(only_on(&machines, "current", "Tool").is_none());
    }

    #[test]
    fn a_machine_override_changes_one_key_and_re_enabling_writes_a_tombstone() {
        let machine = Machine {
            id: "remote".into(),
            name: "Test".into(),
            online: true,
            is_current: false,
        };
        let key = overlay_key(&machine, "Shell | Tools").unwrap();
        assert_eq!(key, "enable|remote|Shell | Tools");
        let overlays = serde_json::from_value(json!({"entries":[
            {"key":"other","value":null,"deleted":true,"timestamp":{"wallMs":82,"counter":4}}
        ]}))
        .unwrap();
        let off = json!({"entries": [change(&overlays, &key, true, 10, "device")]});
        assert_eq!(off["entries"].as_array().unwrap().len(), 1);
        assert_eq!(off["entries"][0]["timestamp"]["counter"], 5);
        let disabled_here: Synced = serde_json::from_value(off).unwrap();
        assert!(disabled(&disabled_here, &key));
        let on = json!({"entries": [change(&disabled_here, &key, false, 100, "device")]});
        assert_eq!(on["entries"][0]["deleted"], true);
        assert!(on["entries"][0]["value"].is_null());
        assert!(!disabled(&serde_json::from_value(on).unwrap(), &key));
    }
}
