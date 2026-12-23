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
            let import = Call::Post(
                "/v1/native-mcps/import".into(),
                json!({"identities":[item.identity]}),
            )
            .then(|pane, result: Value, cx| {
                if result["outcomes"][0]["status"] == "failed" {
                    pane.error = Some(
                        "Couldn’t import this MCP server. Check its harness configuration.".into(),
                    );
                } else {
                    pane.saved(cx);
                }
            })
            .confirm(
                format!("Import {}?", item.name),
                "This copies configuration from the harness. Only import servers you trust.",
                "Import",
            );
            let label = if item.already_managed {
                "Imported"
            } else {
                "Import…"
            };
            candidates.push(
                ui.line(item.name.clone(), item.found_in.join(", ")).child(
                    ui.button(format!("import-{i}"), label, import)
                        .disabled(ui.busy() || item.already_managed),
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
                .confirm(
                    format!("Restore {}?", r.server_name),
                    "This restores the server in the harness configuration.",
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

impl Native {
    fn row(&self, ui: &Ui) -> Div {
        let key = format!("{}-{}", self.harness_id, self.server_name);
        let mut data = json!({"harnessId":self.harness_id,"serverName":self.server_name});
        let remove = Call::Post("/v1/native-mcps/remove".into(), data.clone())
            .save()
            .confirm(
                format!("Remove {} from {}?", self.server_name, self.harness_id),
                "This edits the harness configuration on this machine.",
                "Remove",
            );
        let enabled = self.enabled.unwrap_or(true);
        data["enabled"] = json!(!enabled);
        let update = Call::Post("/v1/native-mcps/set-enabled".into(), data)
            .save()
            .confirm(
                format!("Change {}?", self.server_name),
                "This edits the harness configuration on this machine.",
                "Apply",
            );
        ui.line(self.server_name.clone(), "")
            .when(self.supports_disable, |r| {
                r.child(ui.toggle(key.clone(), self.server_name.clone(), enabled, update))
            })
            .when(self.supports_remove, |r| {
                r.child(ui.button(format!("remove-{key}"), "Remove…", remove))
            })
    }
}
