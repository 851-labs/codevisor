mod accounts;
mod catalog;
mod config;
mod lists;
mod mcp;
mod native;

use super::*;
use accounts::Accounts;
pub(super) use catalog::catalog;
pub(super) use lists::list;
pub(super) use native::native;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Server {
    id: String,
    name: String,
    kind: String,
    can_edit: bool,
    can_remove: bool,
    transport: String,
    url: Option<String>,
    command: Option<String>,
    args: Vec<String>,
    #[serde(default)]
    header_names: Vec<String>,
    #[serde(default)]
    environment_names: Vec<String>,
    enabled: bool,
    auth_type: String,
    oauth_scope: Option<String>,
    connection_state: String,
    tool_count: usize,
    catalog_id: Option<String>,
    catalog_version: Option<String>,
    #[serde(default)]
    capabilities: Value,
}

struct Plugins(Vec<Server>);
struct Detail {
    server: Server,
    machine: Option<Machine>,
    accounts: Option<Accounts>,
    automations: Option<usize>,
}
#[derive(Deserialize)]
struct Machine {
    enabled: bool,
}

pub(super) async fn load(client: &Client, id: Option<&String>) -> Result<Box<dyn Screen>> {
    let mut servers: Vec<Server> = client.get("/v1/mcps").await?;
    if let Some(id) = id {
        let Some(server) = servers.into_iter().find(|s| s.id == *id) else {
            anyhow::bail!("Plugin unavailable")
        };
        let path = format!("{}/machine-state", server.path());
        let (machine, accounts, subscriptions) = tokio::join!(
            client.get(&path),
            accounts::load(client, &server),
            lists::subscriptions(client, id)
        );
        return Ok(Box::new(Detail {
            server,
            machine: machine.ok(),
            accounts,
            automations: subscriptions.ok().map(|items| items.len()),
        }));
    }
    servers.sort_by_cached_key(|s| s.name.to_lowercase());
    Ok(Box::new(Plugins(servers)))
}

impl Screen for Plugins {
    fn body(&self, ui: &Ui) -> Div {
        let items = vec![
            ("Browse Plugins…".into(), false, Action::go(Page::Catalog)),
            ("Add HTTP Server…".into(), false, mcp::editor(None, true)),
            (
                "Add Command Server…".into(),
                false,
                mcp::editor(None, false),
            ),
            (
                "Import from Harness…".into(),
                false,
                Action::go(Page::Native),
            ),
        ];
        let mut body = ui
            .stack()
            .child(ui.actions().child(ui.menu("add", "Add Plugin", items)));
        if self.0.len() > 8 {
            body = body.child(ui.search());
        }
        for (title, builtin) in [("Built-in Tools", true), ("Plugins", false)] {
            let mut rows: Vec<_> = self
                .0
                .iter()
                .filter(|s| s.builtin() == builtin && ui.matches(&s.name))
                .map(|s| {
                    ui.link(
                        s.id.clone(),
                        s.name.clone(),
                        s.summary(),
                        Action::go(Page::Plugin(s.id.clone())),
                    )
                })
                .collect();
            if rows.is_empty() {
                if builtin {
                    continue;
                }
                rows.push(ui.empty("No plugins"));
            }
            body = body.child(ui.section(title, rows));
        }
        body
    }
}

impl Server {
    fn path(&self) -> String {
        format!("/v1/mcps/{}", segment(&self.id))
    }
    fn builtin(&self) -> bool {
        self.kind != "managed"
    }
    fn summary(&self) -> String {
        if !self.enabled {
            return "Off".to_owned();
        }
        let state = match self.connection_state.as_str() {
            "needsAuthorization" => "Sign in required",
            "needsSetup" => "Setup required",
            "connected" => "Connected",
            "expired" => "Sign-in expired",
            "unavailable" => "Unavailable",
            "connecting" => "Connecting…",
            "error" => "Connection failed",
            _ => "Disconnected",
        };
        format!("{state} · {} tools", self.tool_count)
    }

    fn connection(&self, ui: &Ui) -> Div {
        let mut rows = vec![
            ui.line(self.name.clone(), self.summary())
                .when(
                    self.can_edit && !self.builtin() && self.catalog_id.is_none(),
                    |r| {
                        r.child(ui.button(
                            "edit",
                            "Edit…",
                            mcp::editor(Some(self.clone()), self.transport == "http"),
                        ))
                    },
                )
                .when(!self.builtin(), |r| {
                    r.child(
                        ui.button(
                            "connect",
                            "Connect",
                            Call::Post(format!("{}/connect", self.path()), json!({})).save(),
                        )
                        .disabled(!self.enabled || ui.busy()),
                    )
                }),
        ];
        if let Some(version) = &self.catalog_version {
            rows.push(ui.line("Version", "").child(version.clone()));
        }
        if self.auth_type == "oauth" {
            let start = oauth(Call::Post(
                format!("{}/oauth-start", self.path()),
                json!({}),
            ));
            let disconnect = Call::Post(format!("{}/oauth-disconnect", self.path()), json!({}))
                .save()
                .confirm(
                    format!("Sign out of {}?", self.name),
                    "This removes the saved authorization for this server.",
                    "Sign Out",
                );
            let signed_in = self.connection_state == "connected";
            rows.push(
                ui.line("OAuth", "")
                    .child(ui.button("oauth", "Sign In…", start))
                    .when(signed_in, |r| {
                        r.child(ui.button("disconnect", "Sign Out…", disconnect))
                    }),
            );
        }
        ui.section("Connection", rows)
    }
}

impl Screen for Detail {
    fn in_progress(&self) -> bool {
        self.server.connection_state == "connecting"
    }
    fn title(&self) -> Option<&str> {
        Some(&self.server.name)
    }
    fn body(&self, ui: &Ui) -> Div {
        let s = &self.server;
        let mut view = ui.stack().child(s.connection(ui));
        if let Some(accounts) = &self.accounts {
            view = view.child(accounts.section(ui, s));
        }
        if s.kind != "codevisor" {
            let global = Call::Patch(s.path(), json!({"enabled":!s.enabled})).save();
            let mut rows = vec![
                ui.line("Enabled", "Applies to all machines.")
                    .child(ui.toggle("enabled", "Enabled", s.enabled, global)),
            ];
            if let Some(machine) = &self.machine {
                let local = Call::Put(
                    format!("{}/machine-state", s.path()),
                    json!({"enabled":!machine.enabled}),
                )
                .save();
                rows.push(
                    ui.line("This machine", "").child(
                        ui.toggle("here", "This machine", machine.enabled, local)
                            .disabled(ui.busy() || !s.enabled),
                    ),
                );
            }
            view = view.child(ui.section("Machines", rows));
        }
        if s.kind == "computerUse" {
            view = view.child(ui.section(
                "Permissions",
                vec![ui.link(
                    "permissions",
                    "Manage permissions",
                    "Computer Use needs Accessibility and Screen Recording on macOS.",
                    Action::go(Page::Tab(SettingsTab::General)),
                )],
            ));
        }
        let mut lists = vec![];
        for (key, title) in [
            ("tools", "Tools"),
            ("skills", "Skills"),
            ("events", "Events"),
            ("panes", "Panes"),
            ("ingress", "Ingress"),
            ("automations", "Automations"),
        ] {
            let count = match key {
                "automations" => self.automations.unwrap_or_default(),
                "tools" => s.capabilities[key]
                    .as_array()
                    .map_or(s.tool_count, Vec::len),
                _ => s.capabilities[key].as_array().map_or(0, Vec::len),
            };
            if count > 0 {
                lists.push(ui.link(
                    key,
                    format!("{title} ({count})"),
                    "",
                    Action::go(Page::PluginList(s.id.clone(), title.into())),
                ));
            }
        }
        if !lists.is_empty() {
            view = view.child(ui.section("", lists));
        }
        if s.can_remove && !s.builtin() {
            let remove = Call::Delete(s.path())
                .returning(SettingsTab::Plugins)
                .confirm(
                    format!("Remove {}?", s.name),
                    "It will be removed from every machine.",
                    "Remove Plugin",
                );
            view = view.child(
                ui.actions()
                    .child(ui.button("remove", "Remove…", remove).danger()),
            );
        }
        view
    }
}

fn installed(call: Call) -> Action {
    call.then(|pane, server: Server, cx| {
        pane.navigate(Page::Plugin(server.id), cx);
        pane.changed(cx);
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Authorization {
    authorization_url: String,
    callback_scheme: Option<String>,
}

fn oauth(call: Call) -> Action {
    call.then(|pane, response: Authorization, cx| {
        let open = Action::link(response.authorization_url);
        let mut form = if response.callback_scheme.is_some() {
            Form::new("Sign In", "Complete Sign-In", |v| {
                Ok(Call::Post(
                    "/v1/plugins/oauth/complete".into(),
                    json!({"callbackUrl":v.text("url")}),
                )
                .save())
            })
            .field(Field::new("url", "Callback URL").secret().required())
        } else {
            Form::new("Sign In", "Done", |_| Ok(Action::new(SettingsPane::saved)))
        };
        form = form
            .note("Complete authorization in your browser, then return here.")
            .extra("Open in Browser", open.clone());
        pane.edit(form, cx);
        open.invoke(pane, cx);
    })
}
