mod account_api;
mod accounts;
use account_api::AccountApi;
mod providers;

use super::*;
use accounts::Auth;
pub(super) use providers::providers;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Harness {
    id: String,
    name: String,
    symbol_name: String,
    enabled: bool,
    desired_enabled: Option<bool>,
    readiness: Readiness,
    auth: Option<Auth>,
    install_hint: Option<String>,
    #[serde(default)]
    install_methods: Vec<Install>,
    lifecycle: Option<Lifecycle>,
    update_info: Option<updates::Version>,
    #[serde(default)]
    settings: Preferences,
}

#[derive(Default, Deserialize)]
struct Preferences {
    global: Option<Preference>,
}
#[derive(Deserialize)]
struct Preference {
    installed: Option<bool>,
    enabled: Option<bool>,
}

#[derive(Deserialize)]
struct Readiness {
    state: String,
    version: Option<String>,
    path: Option<String>,
    detail: Option<String>,
}
#[derive(Deserialize)]
struct Install {
    id: String,
    label: String,
    command: String,
    available: bool,
    recommended: bool,
}
#[derive(Deserialize)]
struct Lifecycle {
    phase: String,
}

#[derive(Deserialize)]
struct Reports {
    entries: Vec<Report>,
}
#[derive(Deserialize)]
struct Report {
    value: Value,
    #[serde(default)]
    deleted: bool,
}

struct Harnesses(Vec<Harness>);
struct Detail {
    harness: Harness,
    can_uninstall: bool,
}

pub(super) async fn load(client: &Client, id: Option<&String>) -> Result<Box<dyn Screen>> {
    let mut all: Vec<Harness> = client.get("/v1/harnesses?include=lifecycle").await?;
    if let Some(id) = id {
        let Some(mut harness) = all.into_iter().find(|h| h.id == *id) else {
            anyhow::bail!("Harness unavailable")
        };

        let can_uninstall = client
            .get::<Reports>("/v1/sync/harness-readiness")
            .await
            .is_ok_and(|reports| reports.can_uninstall(id));
        if let Some(auth) = &mut harness.auth {
            auth.load(id, client).await;
        }
        return Ok(Box::new(Detail {
            harness,
            can_uninstall,
        }));
    }
    all.sort_by_cached_key(|h| h.name.to_lowercase());
    Ok(Box::new(Harnesses(all)))
}

impl Reports {
    fn can_uninstall(&self, id: &str) -> bool {
        self.entries
            .iter()
            .filter(|entry| !entry.deleted)
            .filter_map(|entry| entry.value["harnesses"].as_array())
            .flatten()
            .any(|h| {
                h["id"] == id
                    && h["canUninstall"]
                        .as_bool()
                        .or_else(|| h["installed"].as_bool())
                        == Some(true)
            })
    }
}

impl Harness {
    fn path(&self) -> String {
        format!("/v1/harnesses/{}", segment(&self.id))
    }
    fn ready(&self) -> bool {
        self.readiness.state == "ready"
    }
    fn installed(&self) -> bool {
        self.settings
            .global
            .as_ref()
            .and_then(|p| p.installed)
            .unwrap_or(self.ready())
    }
    fn on(&self) -> bool {
        self.settings
            .global
            .as_ref()
            .and_then(|p| p.enabled)
            .or(self.desired_enabled)
            .unwrap_or(self.enabled)
    }
    fn busy(&self) -> bool {
        self.lifecycle
            .as_ref()
            .is_some_and(|l| matches!(l.phase.as_str(), "updating" | "installing" | "uninstalling"))
    }
    fn status(&self) -> String {
        if let Some(l) = &self.lifecycle
            && l.phase != "idle"
        {
            return l.phase.clone();
        }
        if !self.ready() {
            return "Not installed on this machine".into();
        }
        if !self.on() {
            return "Off".into();
        }
        self.auth.as_ref().map_or("Ready", Auth::status).to_owned()
    }
    fn toggle(&self, ui: &Ui) -> impl IntoElement + use<> {
        let action = Call::Patch(self.path(), json!({"enabled":!self.on()})).save();
        ui.toggle(
            format!("enable-{}", self.id),
            self.name.clone(),
            self.on(),
            action,
        )
        .disabled(ui.busy() || self.busy())
    }
    fn row(&self, ui: &Ui) -> Div {
        let go = Action::go(Page::Harness(self.id.clone()));
        let label = if !self.installed() {
            "Add…"
        } else if self.auth.is_some() {
            "Accounts…"
        } else {
            "Details…"
        };
        ui.line(self.name.clone(), self.status())
            .child(ui.button(self.id.clone(), label, go))
            .when(self.installed(), |r| r.child(self.toggle(ui)))
    }
    fn uninstall(&self) -> Action {
        general::write_setting("/v1/sync/harnesses",self.id.clone(),
            json!({"name":self.name,"symbolName":self.symbol_name,"enabled":false,"installed":false,"uninstall":true}))
            .confirm(format!("Uninstall {}?",self.name),"Applies to machines using global settings. Chats and accounts are kept.","Uninstall")
    }
}

impl Screen for Harnesses {
    fn in_progress(&self) -> bool {
        self.0.iter().any(Harness::busy)
    }
    fn body(&self, ui: &Ui) -> Div {
        let scan = Call::Post("/v1/harnesses/rescan".into(), json!({})).save();
        let refresh = Call::Post("/v1/harnesses/auth/refresh?mode=settle".into(), json!({})).save();
        let mut view = ui
            .stack()
            .child(
                ui.actions()
                    .child(ui.button("scan", "Rescan", scan))
                    .child(ui.button("refresh-auth", "Refresh Accounts", refresh)),
            )
            .child(ui.search());
        let mut any = false;
        for (title, installed) in [("Harnesses", true), ("Add Harness", false)] {
            let rows: Vec<_> = self
                .0
                .iter()
                .filter(|h| h.installed() == installed && ui.matches(&h.name))
                .map(|h| h.row(ui))
                .collect();
            if !rows.is_empty() {
                view = view.child(ui.section(title, rows));
                any = true;
            }
        }
        view.when(!any, |col| col.child(ui.empty("No matching harnesses")))
    }
}

impl Screen for Detail {
    fn in_progress(&self) -> bool {
        self.harness.busy()
    }
    fn title(&self) -> Option<&str> {
        Some(&self.harness.name)
    }
    fn body(&self, ui: &Ui) -> Div {
        let h = &self.harness;
        let mut rows=vec![ui.line(h.name.clone(),h.status())
            .when(h.installed(),|r|r.child(h.toggle(ui)))
            .when(!h.installed(),|r|r.child(ui.button("add","Add",Call::Patch(h.path(),json!({"enabled":true})).save()
                .confirm(format!("Add {}?",h.name),"Codevisor will enable this harness on machines using global settings.","Add"))))];
        if let Some(path) = &h.readiness.path {
            rows.push(ui.line("Executable", path.clone()));
        }
        if let Some(version) = &h.readiness.version {
            rows.push(ui.line("Version", "").child(version.clone()));
        }
        if let Some(update) = &h.update_info
            && update.update_available
        {
            let title = format!(
                "Update to {}",
                update.latest_version.as_deref().unwrap_or("latest")
            );
            rows.push(
                ui.line(title, update.notes.clone().unwrap_or_default())
                    .child(
                        ui.button("update", "Update…", updates::install(&h.id, &h.name))
                            .disabled(ui.busy() || h.busy()),
                    ),
            );
        }
        let mut view = ui.stack().child(ui.section("", rows));
        if !h.ready() {
            let mut options = vec![];
            for method in &h.install_methods {
                let install=Call::Post(format!("{}/install",h.path()),json!({"methodId":method.id})).save()
                    .confirm(format!("Install {}?",h.name),format!("This runs the following command on this machine and enables the harness.\n{}",method.command),"Install");
                let help = if method.recommended {
                    "Recommended"
                } else {
                    ""
                };
                options.push(
                    ui.line(method.label.clone(), help).child(
                        ui.button(method.id.clone(), "Install…", install)
                            .disabled(!method.available || h.busy() || ui.busy()),
                    ),
                );
            }
            if let Some(hint) = h.install_hint.as_ref().or(h.readiness.detail.as_ref()) {
                options.push(ui.note(hint.clone()));
            }
            if !options.is_empty() {
                view = view.child(ui.section("Installation", options));
            }
        } else if let Some(auth) = &h.auth {
            view = view.child(auth.section(ui, h));
        }
        if self.can_uninstall && h.installed() {
            view = view.child(
                ui.actions().child(
                    ui.button("uninstall", "Uninstall…", h.uninstall())
                        .danger()
                        .disabled(ui.busy() || h.busy()),
                ),
            );
        }
        view
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn uninstall_requires_an_eligible_non_deleted_machine() {
        let reports:Reports=serde_json::from_value(json!({"entries":[
            {"deleted":true,"value":{"harnesses":[{"id":"x","canUninstall":true}]}},
            {"value":{"harnesses":[{"id":"x","installed":true,"canUninstall":false},{"id":"y","installed":true}]}}
        ]})).unwrap();
        assert!(!reports.can_uninstall("x"));
        assert!(reports.can_uninstall("y"));
    }

    #[test]
    fn desired_preference_survives_an_unauthenticated_harness() {
        let harness: Harness =
            serde_json::from_value(json!({"id":"tool","name":"Tool","symbolName":"brain",
            "enabled":false,"desiredEnabled":true,"readiness":{"state":"ready"}}))
            .unwrap();
        assert!(harness.on());
        assert!(harness.installed());
    }
}
