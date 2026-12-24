use super::*;

#[derive(Deserialize)]
struct Scan {
    candidates: Vec<Candidate>,
    harnesses: Vec<Harness>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Candidate {
    identity: String,
    name: String,
    found_in: Vec<String>,
    already_managed: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Harness {
    harness_name: String,
    servers: Vec<Native>,
    error: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Native {
    harness_id: String,
    harness_name: String,
    scope: String,
    identity: String,
    url: Option<String>,
    command: Option<String>,
    header_names: Vec<String>,
    env_names: Vec<String>,
    server_name: String,
    enabled: Option<bool>,
    supports_disable: bool,
    supports_remove: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Removal {
    id: String,
    server_name: String,
    harness_id: String,
    restored_at: Option<String>,
}
#[derive(Deserialize)]
struct Import {
    outcomes: Vec<Outcome>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Outcome {
    identity: String,
    status: String,
    server_id: Option<String>,
    warnings: Vec<String>,
}

struct NativeServers {
    scan: Scan,
    removals: Vec<Removal>,
}

pub(crate) async fn native(client: &Client) -> Result<Box<dyn Screen>> {
    let (scan, removals) = tokio::try_join!(
        client.get("/v1/native-mcps"),
        client.get("/v1/native-mcps/removals")
    )?;
    Ok(Box::new(NativeServers { scan, removals }))
}

impl Screen for NativeServers {
    fn body(&self, ui: &Ui) -> Div {
        let mut candidates = vec![];
        for (i, item) in self.scan.candidates.iter().enumerate() {
            let source = self.scan.source(&item.identity);
            let import = item.import(source);
            let label = if item.already_managed {
                "Imported"
            } else {
                "Import…"
            };
            candidates.push(
                ui.line(item.name.clone(), item.found_in.join(", ")).child(
                    ui.button(format!("import-{i}"), label, import)
                        .disabled(ui.busy() || item.already_managed || source.is_none())
                        .accessibility_label(format!("{label} {}", item.name)),
                ),
            );
        }
        if candidates.is_empty() {
            candidates.push(ui.empty("No MCP servers found"));
        }
        let mut body = ui
            .stack()
            .child(ui.section("Found in Harnesses", candidates));
        for harness in &self.scan.harnesses {
            let mut rows = vec![];
            if harness.error.is_some() {
                rows.push(ui.note("Couldn’t read the configuration."));
            }
            for server in &harness.servers {
                rows.push(server.row(ui));
            }
            if !rows.is_empty() {
                body = body.child(ui.section(harness.harness_name.clone(), rows));
            }
        }
        let removed: Vec<_> = self
            .removals
            .iter()
            .filter(|r| r.restored_at.is_none())
            .map(|r| {
                let restore = Call::Post(
                    format!("/v1/native-mcps/removals/{}/restore", segment(&r.id)),
                    json!({}),
                )
                .save()
                .review(
                    format!("Restore “{}” in {}?", r.server_name, r.harness_id),
                    "This puts the saved server entry and its settings back into the harness configuration on the connected machine.",
                    "Restore",
                );
                ui.line(r.server_name.clone(), r.harness_id.clone())
                    .child(ui.button(r.id.clone(), "Restore…", restore))
            })
            .collect();
        body.when(!removed.is_empty(), |c| {
            c.child(ui.section("Removed Servers", removed))
        })
    }
}

impl Scan {
    fn source(&self, identity: &str) -> Option<&Native> {
        self.harnesses
            .iter()
            .flat_map(|h| &h.servers)
            .filter(|s| s.identity == identity)
            .min_by_key(|s| s.scope != "global")
    }
}

impl Candidate {
    fn import(&self, source: Option<&Native>) -> Action {
        let Some(source) = source else {
            return Action::new(SettingsPane::refresh);
        };
        let identity = self.identity.clone();
        Call::Post("/v1/native-mcps/import".into(), json!({"identities":[identity]}))
            .then(move |pane, result: Import, cx| {
                match result.outcomes.into_iter().find(|o| o.identity == identity) {
                    Some(outcome) if outcome.status == "imported" => {
                        if let Some(id) = outcome.server_id {
                            pane.navigate(Page::Plugin(id), cx);
                            pane.changed(cx);
                        } else {
                            pane.saved(cx);
                        }
                        pane.message = Some(if outcome.warnings.is_empty() {
                            "MCP server imported. The original harness entry is unchanged."
                        } else {
                            "Imported with warnings. Check authentication and any variables that reference your shell before using this server."
                        }.into());
                    }
                    Some(outcome) if outcome.status == "skipped" => {
                        pane.reload(cx);
                        pane.message = Some("Already managed by Codevisor. Nothing was imported.".into());
                    }
                    _ => pane.error = Some("Couldn’t import this MCP server. Refresh and check its harness configuration.".into()),
                }
            })
            .review(format!("Import “{}”?", self.name), source.preview(), "Import")
    }
}

impl Native {
    fn preview(&self) -> String {
        let mut text = format!(
            "Codevisor will copy and enable “{}” from {}. The original harness entry stays in place.",
            self.server_name, self.harness_name
        );
        if let Some(origin) = self.url.as_deref().and_then(mcp::origin) {
            text.push_str(&format!("\n\nConnects to {origin}"));
        } else if let Some(command) = &self.command {
            text.push_str(&format!(
                "\n\nRuns “{}” on the connected machine.",
                mcp::program(command)
            ));
        }
        if !self.header_names.is_empty() || !self.env_names.is_empty() {
            text.push_str(&format!(
                "\n\nConfigured headers ({}) and environment variables ({}) will be copied, including any saved credentials.",
                self.header_names.len(), self.env_names.len()
            ));
        }
        format!("{text}\n\n{CONSENT}")
    }

    fn row(&self, ui: &Ui) -> Div {
        let key = format!("{}-{}", self.harness_id, self.server_name);
        let mut data = json!({"harnessId":self.harness_id,"serverName":self.server_name});
        let remove = Call::Post("/v1/native-mcps/remove".into(), data.clone())
            .save()
            .confirm(
                format!("Remove “{}” from {}?", self.server_name, self.harness_name),
                "This removes the harness entry on the connected machine. You can restore it under Removed Servers. Imported copies in Codevisor are kept.",
                "Remove",
            );
        let enabled = self.enabled.unwrap_or(true);
        data["enabled"] = json!(!enabled);
        let verb = if enabled { "Disable" } else { "Enable" };
        let update = Call::Post("/v1/native-mcps/set-enabled".into(), data)
            .save()
            .confirm(
                format!("{verb} “{}” in {}?", self.server_name, self.harness_name),
                "This changes the harness configuration on the connected machine. Imported copies in Codevisor are unchanged.",
                verb,
            );
        ui.line(
            self.server_name.clone(),
            if self.scope == "project" {
                "Project"
            } else {
                "Global"
            },
        )
        .when(self.supports_disable, |r| {
            r.child(ui.toggle(key.clone(), self.server_name.clone(), enabled, update))
        })
        .when(self.supports_remove, |r| {
            r.child(ui.button(format!("remove-{key}"), "Remove…", remove))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_uses_global_source_and_keeps_credentials_and_paths_private() {
        let item = |scope: &str| {
            json!({
                "identity":"example","serverName":"Test","harnessId":"h","harnessName":"Harness",
                "scope":scope,"headerNames":["token"],"envNames":[],
                "url":"https://example.test/private?key=sensitive","supportsDisable":true,"supportsRemove":true
            })
        };
        let scan: Scan = serde_json::from_value(json!({
            "candidates":[],"harnesses":[{"harnessName":"Harness","servers":[item("project"),item("global")]}]
        })).unwrap();
        let source = scan.source("example").unwrap();
        assert_eq!(source.scope, "global");
        let preview = source.preview();
        assert!(preview.contains("https://example.test") && preview.contains("headers (1)"));
        assert!(!preview.contains("sensitive") && !preview.contains("private"));
        assert!(scan.source("other").is_none());
    }
}
