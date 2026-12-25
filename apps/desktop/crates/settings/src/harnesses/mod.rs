mod account_api;
mod accounts;
mod claude;
mod credentials;
mod devin;
mod machines;
mod overview;
mod page;
mod providers;
mod routes;
mod sign_in;

use super::*;
pub(super) use crate::routes::MachineRoutes as HarnessRoutes;
use crate::routes::{Host, valid_id};
use account_api::AccountApi;
use accounts::Auth;
use claude::Question;
use fleet::Fleet;
pub(super) use page::AccountPage;
use page::Scope;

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
#[serde(rename_all = "camelCase")]
struct Lifecycle {
    phase: String,
    failed_phase: Option<String>,
    terminal_id: Option<String>,
}

struct Harnesses {
    all: Vec<Harness>,
    fleet: Fleet,
    question: Option<Question>,
}
struct Detail {
    harness: Harness,
    fleet: Fleet,
    question: Option<Question>,
}

const CATALOG: &str = "/v1/harnesses?include=lifecycle";

pub(super) async fn load(client: &Client, id: Option<&str>) -> Result<Box<dyn Screen>> {
    if let Some(id) = id {
        return Ok(Box::new(Detail::load(client, id).await?));
    }
    let (catalog, question, fleet) = tokio::join!(
        client.get::<Vec<Harness>>(CATALOG),
        claude::question(client, None),
        Fleet::load(client, fleet::Service::Harness)
    );
    let mut all = catalog?;
    all.sort_by_cached_key(|h| h.name.to_lowercase());
    Ok(Box::new(Harnesses {
        all,
        question,
        fleet,
    }))
}

impl Harness {
    async fn find(client: &Client, id: &str) -> Result<Self> {
        anyhow::ensure!(valid_id(id), "Invalid harness");
        let all = client.get::<Vec<Harness>>(CATALOG).await?;
        let mut matching = all.into_iter().filter(|h| h.id == id);
        let Some(harness) = matching.next() else {
            anyhow::bail!("Harness unavailable");
        };
        anyhow::ensure!(matching.next().is_none(), "Ambiguous harness");
        Ok(harness)
    }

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
    fn supports_accounts(&self) -> bool {
        matches!(self.id.as_str(), "pi" | "opencode" | "devin")
            || self.auth.as_ref().is_some_and(Auth::required)
    }

    fn status(&self) -> String {
        if let Some(l) = &self.lifecycle {
            match l.phase.as_str() {
                "installing" => return "Installing…".into(),
                "uninstalling" => return "Uninstalling…".into(),
                "updating" => return "Updating…".into(),
                "failed" => {
                    return match l.failed_phase.as_deref() {
                        Some("installing") => "Installation failed",
                        Some("uninstalling") => "Uninstall failed",
                        Some("updating") => "Update failed",
                        _ => "Setup failed",
                    }
                    .into();
                }
                _ => (),
            }
        }
        if !self.ready() {
            return "Not installed on the connected machine".into();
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
    fn uninstall(&self, targets: &[&str]) -> Action {
        let preference = json!({
            "name":self.name,"symbolName":self.symbol_name,"enabled":false,"installed":false,"uninstall":true
        });
        let names = targets.join(", ");
        general::write_setting("/v1/sync/harnesses", self.id.clone(), preference)
            .confirm(
                format!("Uninstall {}?", self.name),
                format!("This disables the harness on all machines using global settings. These machines report they can uninstall it when they sync.\n\n{names}\n\nChats and accounts are kept."),
                "Uninstall",
            )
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
        let mut rows = vec![self.heading(ui)];
        if let Some(lifecycle) = h.lifecycle.as_ref()
            && lifecycle.phase == "installing"
            && let Some(id) = lifecycle.terminal_id.as_ref().filter(|s| !s.is_empty())
        {
            let key = format!("harness-lifecycle:{}", h.id);
            rows.push(
                ui.line(
                    "Installation",
                    "View installer output on the connected machine.",
                )
                .child(ui.button(
                    "install-output",
                    "Open Terminal",
                    Action::event(SettingsEvent::Terminal(
                        desktop_core::HarnessTerminal::Installation {
                            key,
                            terminal_id: id.clone(),
                        },
                    )),
                )),
            );
        }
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
        let mut view = ui
            .stack()
            .when_some(
                self.question
                    .as_ref()
                    .and_then(|question| question.section(ui)),
                |view, section| view.child(section),
            )
            .child(ui.section("", rows));
        if !h.ready() {
            let mut options = vec![];
            for method in &h.install_methods {
                let command = &method.command;
                let install = Call::Post(format!("{}/install", h.path()), json!({"methodId":method.id}))
                    .save()
                    .review(
                        format!("Install {}?", h.name),
                        format!("This runs the following command on the connected machine and enables the harness on machines using global settings.\n\n{command}"),
                        "Install",
                    );
                let help = if !method.available {
                    "Unavailable on the connected machine"
                } else if method.recommended {
                    "Recommended"
                } else {
                    ""
                };
                options.push(
                    ui.line(method.label.clone(), help).child(
                        ui.button(method.id.clone(), "Install…", install)
                            .accessibility_label(format!(
                                "Install {} using {}",
                                h.name, method.label
                            ))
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
        }
        if h.supports_accounts()
            || self.fleet.machines.len() > 1
            || (h.installed() && !self.fleet.machines.is_empty())
        {
            view = view.child(self.machines(ui));
        }
        let targets = self.fleet.uninstall_targets(&h.id);
        if !targets.is_empty() && h.installed() {
            view = view.child(
                ui.actions().child(
                    ui.button("uninstall", "Uninstall…", h.uninstall(&targets))
                        .danger()
                        .disabled(ui.busy() || h.busy()),
                ),
            );
        }
        view
    }
}

impl SettingsPane {
    pub fn sign_in_to_claude(&mut self, cx: &mut Context<Self>) {
        if self.busy() || self.client().is_some_and(Client::is_remote) {
            return;
        }
        if let Some(host) = self.current_host() {
            AccountPage::new(host, "claude-code")
                .sign_in()
                .invoke(self, cx);
        } else {
            self.show_harness("claude-code", cx);
        }
    }
}

impl Detail {
    async fn load(client: &Client, id: &str) -> Result<Self> {
        let (harness, fleet, question) = tokio::join!(
            Harness::find(client, id),
            Fleet::load(client, fleet::Service::Harness),
            claude::question(client, Some(id)),
        );
        Ok(Self {
            harness: harness?,
            fleet,
            question,
        })
    }

    fn heading(&self, ui: &Ui) -> Div {
        let h = &self.harness;
        let row = ui.line(h.name.clone(), h.status());
        if h.installed() {
            return row.child(h.toggle(ui));
        }
        if !h.ready() && h.install_methods.iter().any(|m| m.available) {
            return row;
        }
        let add = Call::Patch(h.path(), json!({"enabled":true}))
            .save()
            .review(
                format!("Add {}?", h.name),
                "Codevisor will enable this harness and request installation on machines using global settings.",
                "Add",
            );
        row.child(
            ui.button("add", "Add…", add)
                .disabled(ui.busy() || h.busy()),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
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
