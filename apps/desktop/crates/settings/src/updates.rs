use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Version {
    #[serde(default)]
    pub update_available: bool,
    pub installed_version: Option<String>,
    pub latest_version: Option<String>,
    pub notes: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Server {
    current_version: String,
    latest_version: String,
    update_available: bool,
    checked_at: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Run {
    state: String,
    current_harness_id: Option<String>,
    pausing: usize,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Harness {
    id: String,
    name: String,
    update_info: Option<Version>,
}
struct Updates {
    server: Option<Server>,
    run: Option<Run>,
    harnesses: Vec<Harness>,
    channel: &'static str,
}

pub(super) async fn load(client: &Client, alpha: bool, force: bool) -> Result<Box<dyn Screen>> {
    let channel = if alpha { "alpha" } else { "stable" };
    let path = format!("/v1/update?channel={channel}&refresh={}", u8::from(force));
    let (server, run, harnesses) = tokio::join!(
        client.get::<Server>(&path),
        client.get::<Run>("/v1/updates/run"),
        async {
            if force {
                client
                    .post::<Vec<Harness>>("/v1/harnesses/check-updates", &json!({}))
                    .await
            } else {
                client.get("/v1/harnesses?include=lifecycle").await
            }
        }
    );
    let harnesses = harnesses?
        .into_iter()
        .filter(|h| {
            h.update_info
                .as_ref()
                .is_some_and(|v| v.installed_version.is_some() || v.update_available)
        })
        .collect();
    Ok(Box::new(Updates {
        server: server.ok(),
        run: run.ok(),
        harnesses,
        channel,
    }))
}

fn check() -> Action {
    Action::new(|pane, cx| {
        let client = pane.client.clone();
        let alpha = pane.preferences.alpha_updates_enabled;
        pane.run(
            cx,
            async move { load(&client, alpha, true).await },
            |pane, screen, cx| pane.display(screen, cx),
        );
    })
}

pub(super) fn install(id: &str, title: &str) -> Action {
    Call::Post(format!("/v1/harnesses/{}/update", segment(id)), json!({}))
        .save()
        .confirm(
            format!("Update {title}?"),
            "Running chats may pause while the update installs.",
            "Update",
        )
}

impl Screen for Updates {
    fn in_progress(&self) -> bool {
        self.run.as_ref().is_some_and(|r| r.state != "idle")
    }
    fn update_count(&self) -> Option<usize> {
        let server = usize::from(self.server.as_ref().is_some_and(|s| s.update_available));
        Some(
            server
                + self
                    .harnesses
                    .iter()
                    .filter(|h| h.update_info.as_ref().is_some_and(|i| i.update_available))
                    .count(),
        )
    }
    fn body(&self, ui: &Ui) -> Div {
        let busy = self.in_progress();
        let mut body = ui.stack();
        if let Some(run) = &self.run
            && busy
        {
            let cancel = Call::Delete("/v1/updates/run".into()).save().confirm(
                "Cancel updates?",
                "Updates already installed will be kept.",
                "Cancel Updates",
            );
            body = body.child(ui.section(
                "Progress",
                vec![
                        ui.line(
                            run.current_harness_id
                                .clone()
                                .unwrap_or_else(|| "Updating".into()),
                            format!("{} · {} pausing", run.state, run.pausing),
                        )
                        .child(ui.button(
                            "cancel-update",
                            "Cancel…",
                            cancel,
                        )),
                    ],
            ));
        }
        let mut rows = vec![];
        if let Some(server) = &self.server {
            let detail = if server.update_available {
                format!("{} → {}", server.current_version, server.latest_version)
            } else {
                format!("{} · Up to date", server.current_version)
            };
            let update = Call::Post(
                format!("/v1/update/apply?channel={}", self.channel),
                json!({}),
            )
            .save()
            .confirm(
                "Update Codevisor Server?",
                "Running chats may pause while the server restarts.",
                "Update",
            );
            rows.push(
                ui.line("Codevisor Server", detail)
                    .when(server.update_available, |r| {
                        r.child(
                            ui.button("update-server", "Update", update)
                                .disabled(ui.busy() || busy),
                        )
                    }),
            );
        } else {
            rows.push(ui.line("Server update information unavailable", ""));
        }
        let last = self
            .server
            .as_ref()
            .and_then(|s| s.checked_at.as_deref())
            .unwrap_or_default();
        rows.push(
            ui.line("Last checked", last.to_owned()).child(
                ui.button("check", "Check for Updates", check())
                    .disabled(ui.busy() || busy),
            ),
        );
        body = body.child(ui.section("Software Update", rows));
        let mut tools = vec![];
        let mut available = vec![];
        for h in &self.harnesses {
            let Some(info) = &h.update_info else {
                continue;
            };
            let mut version = info.installed_version.clone().unwrap_or_default();
            if info.update_available {
                available.push(&h.id);
                if let Some(latest) = &info.latest_version {
                    version.push_str(&format!(" → {latest}"));
                }
            }
            tools.push(
                ui.line(h.name.clone(), version)
                    .when(info.update_available, |r| {
                        r.child(
                            ui.button(h.id.clone(), "Update", install(&h.id, &h.name))
                                .disabled(ui.busy() || busy),
                        )
                    }),
            );
        }
        if !tools.is_empty() {
            body = body.child(ui.section("Harnesses", tools));
        }
        let server = self.server.as_ref().is_some_and(|s| s.update_available);
        if available.len() + usize::from(server) > 1 {
            let mut payload = json!({"harnessIds":available});
            if server {
                payload["serverChannel"] = json!(self.channel);
            }
            let all = Call::Post("/v1/updates/run".into(), payload)
                .save()
                .confirm(
                    "Install all updates?",
                    "Chats may pause and the server may restart.",
                    "Update All",
                );
            body = body.child(
                ui.actions().child(
                    ui.button("all", "Update All", all)
                        .primary()
                        .disabled(ui.busy() || busy),
                ),
            );
        }
        body
    }
}
