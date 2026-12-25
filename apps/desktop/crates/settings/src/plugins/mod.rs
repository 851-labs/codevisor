mod accounts;
mod artwork;
mod builtins;
mod callback;
mod catalog;
mod config;
mod consent;
mod lists;
mod machines;
mod mcp;
mod native;
mod oauth;
pub(super) mod publishers;
#[cfg(test)]
mod tests;

use super::*;
use accounts::Accounts;
pub(super) use catalog::catalog;
pub(super) use lists::{ListKind, list};

const TERMS: &str = "https://codevisor.dev/terms#plugins";
const CONSENT: &str = "Installing lets the plugin access your computer and receive workspace details and anything you share across your devices. Only install plugins you trust.";
pub(super) use native::native;

impl SettingsPane {
    pub fn show_plugin(
        &mut self,
        connection: desktop_core::ConnectionId,
        id: String,
        cx: &mut Context<Self>,
    ) {
        if self.busy()
            || !self
                .client()
                .is_some_and(|c| c.connection_id() == connection)
        {
            return;
        }
        self.offered_setups.insert(id.clone());
        self.navigate(Page::Plugin(id), cx);
    }
}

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
    capabilities: lists::Capabilities,
}

struct Plugins(Vec<Server>);
struct Detail {
    server: Server,
    availability: machines::Availability,
    accounts: Option<Accounts>,
    automations: Option<usize>,
}

#[derive(Clone)]
enum Setup {
    Automatic,
    SkipSignIn,
    Account(accounts::Spec),
}

pub(super) async fn load(client: &Client) -> Result<Box<dyn Screen>> {
    let mut servers: Vec<Server> = client.get("/v1/mcps").await?;
    servers.sort_by_cached_key(|s| s.name.to_lowercase());
    Ok(Box::new(Plugins(servers)))
}

pub(super) async fn detail(
    client: &Client,
    id: &str,
    hosts: Option<routes::Grants>,
) -> Result<Box<dyn Screen>> {
    let servers: Vec<Server> = client.get("/v1/mcps").await?;
    let mut matching = servers.into_iter().filter(|s| s.id == id);
    let Some(server) = matching.next() else {
        anyhow::bail!("Plugin unavailable")
    };
    anyhow::ensure!(matching.next().is_none(), "Ambiguous plugin");
    if let Some(tool) = builtins::Tool::from_server(&server) {
        return builtins::load(client, server, tool, hosts).await;
    }
    Ok(Box::new(Detail::load(client, server, None).await))
}

impl Detail {
    async fn load(client: &Client, server: Server, spec: Option<accounts::Spec>) -> Self {
        let (availability, accounts, subscriptions) = tokio::join!(
            machines::Availability::load(client, &server),
            accounts::load(client, &server, spec),
            lists::subscriptions(client, &server.id)
        );
        Self {
            server,
            availability,
            accounts,
            automations: subscriptions.ok().map(|items| items.len()),
        }
    }

    fn setup(&self) -> Option<Action> {
        if !self.availability.enabled(&self.server) {
            return None;
        }
        if let Some(accounts) = &self.accounts {
            return accounts.setup(&self.server.id, true);
        }
        self.server
            .awaits_authorization()
            .then(|| oauth::server(&self.server.id))
    }
}

impl Screen for Plugins {
    fn body(&self, ui: &Ui) -> Div {
        let items = vec![
            ("Browse Plugins…".into(), false, Action::go(Page::Catalog)),
            ("Add MCP…".into(), false, mcp::editor(None)),
            (
                "Import from Harness…".into(),
                false,
                Action::go(Page::Native),
            ),
        ];
        let mut body =
            ui.stack()
                .child(publishers::manage(ui).child(ui.menu("add", "Add Plugin", items)));
        if self.0.len() > 8 || !ui.query.is_empty() {
            body = body.child(ui.search());
        }
        for (title, builtin) in [("Built-in Tools", true), ("Plugins", false)] {
            let mut rows: Vec<_> = self
                .0
                .iter()
                .filter(|s| s.builtin() == builtin && ui.matches(&s.name))
                .map(|s| {
                    let link = ui.link(
                        s.id.clone(),
                        s.name.clone(),
                        s.summary(),
                        Action::go(Page::Plugin(s.id.clone())),
                    );
                    if s.builtin() {
                        link
                    } else {
                        row()
                            .gap(px(10.))
                            .child(artwork::Artwork::new(ui, &s.id, &s.name, None, 24.))
                            .child(link.flex_1().min_w_0())
                    }
                })
                .collect();
            if rows.is_empty() {
                if builtin {
                    continue;
                }
                rows.push(ui.empty(if ui.query.is_empty() {
                    "No plugins"
                } else {
                    "No matching plugins"
                }));
            }
            body = body.child(ui.section(title, rows));
        }
        body
    }
}

fn server_path(id: &str) -> String {
    format!("/v1/mcps/{}", segment(id))
}

impl Server {
    fn path(&self) -> String {
        server_path(&self.id)
    }
    fn builtin(&self) -> bool {
        self.kind != "managed"
    }
    fn uses_oauth(&self) -> bool {
        !self.builtin() && self.transport == "http" && self.auth_type == "oauth"
    }
    fn awaits_authorization(&self) -> bool {
        self.uses_oauth()
            && matches!(
                self.connection_state.as_str(),
                "needsAuthorization" | "expired"
            )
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
        match self.tool_count {
            1 => format!("{state} · 1 tool"),
            count => format!("{state} · {count} tools"),
        }
    }

    fn connection(&self, ui: &Ui, enabled: bool) -> Div {
        let busy = ui.busy() || self.connection_state == "connecting";
        let can_connect = !self.builtin()
            && !self.awaits_authorization()
            && self.connection_state != "needsSetup";
        let mut rows = vec![
            ui.line(self.name.clone(), self.summary())
                .when(
                    self.can_edit && !self.builtin() && self.catalog_id.is_none(),
                    |r| r.child(ui.button("edit", "Edit…", mcp::editor(Some(self.clone())))),
                )
                .when(can_connect, |r| {
                    let title = if self.connection_state == "connected" {
                        "Reconnect"
                    } else {
                        "Connect"
                    };
                    let connect = Call::Post(format!("{}/connect", self.path()), json!({}));
                    r.child(
                        ui.button("connect", title, installed(connect, Setup::Automatic))
                            .disabled(!enabled || busy),
                    )
                }),
        ];
        if let Some(version) = &self.catalog_version {
            rows.push(ui.line("Version", "").child(version.clone()));
        }
        if !self.builtin() {
            for (label, value) in self.connection_info() {
                rows.push(ui.line(label, value));
            }
        }
        if self.uses_oauth() {
            let signed_in = self.connection_state == "connected";
            let expired = self.connection_state == "expired";
            let description = if signed_in {
                "Signed in"
            } else if expired {
                "Sign-in expired"
            } else {
                "Not signed in"
            };
            if signed_in || self.awaits_authorization() {
                let disconnect = Call::Post(format!("{}/oauth-disconnect", self.path()), json!({}))
                    .save()
                    .confirm(
                        format!("Sign out of {}?", self.name),
                        "This disconnects the plugin and revokes its saved authorization. Other machines sharing this sign-in may need to sign in again.",
                        "Sign Out",
                    );
                rows.push(
                    ui.line("Account", description)
                        .when(!signed_in, |r| {
                            let title = if expired {
                                "Sign In Again…"
                            } else {
                                "Sign In…"
                            };
                            r.child(
                                ui.button("oauth", title, oauth::server(&self.id))
                                    .primary()
                                    .disabled(!enabled || busy),
                            )
                        })
                        .when(signed_in || expired, |r| {
                            r.child(
                                ui.button("disconnect", "Sign Out…", disconnect)
                                    .disabled(busy),
                            )
                        }),
                );
            }
        }
        ui.section("Connection", rows)
    }

    fn connection_info(&self) -> Vec<(&'static str, String)> {
        let http = self.transport == "http";
        let transport = if http { "HTTP" } else { "Local command" };
        let mut rows = vec![("Transport", transport.to_string())];
        if http {
            if let Some(origin) = self.url.as_deref().and_then(mcp::origin) {
                rows.push(("Server", origin));
            }
            let label = match self.auth_type.as_str() {
                "oauth" => "OAuth",
                "bearer" => "Bearer token",
                _ => "None",
            };
            rows.push(("Authorization", label.into()));
            if !self.header_names.is_empty() {
                rows.push((
                    "HTTP Headers",
                    format!("{} configured", self.header_names.len()),
                ));
            }
        } else {
            if let Some(command) = self.command.as_deref() {
                rows.push(("Command", mcp::program(command).to_owned()));
            }
            if !self.environment_names.is_empty() {
                rows.push((
                    "Environment Variables",
                    format!("{} configured", self.environment_names.len()),
                ));
            }
        }
        rows
    }
}

impl Screen for Detail {
    fn first_setup(&self) -> Option<(&str, Action)> {
        let id = self.server.id.as_str();
        if !self.availability.enabled(&self.server) {
            return None;
        }
        Some((id, self.accounts.as_ref()?.setup(id, false)?))
    }
    fn in_progress(&self) -> bool {
        self.server.connection_state == "connecting"
    }
    fn title(&self) -> Option<&str> {
        Some(&self.server.name)
    }
    fn body(&self, ui: &Ui) -> Div {
        let s = &self.server;
        let mut view = ui
            .stack()
            .child(s.connection(ui, self.availability.enabled(s)));
        if let Some(accounts) = &self.accounts {
            view = view.child(accounts.section(ui, s));
        }
        if s.kind != "codevisor" {
            view = view.child(self.availability.section(ui, s));
        }
        view = view.child(ui.section("", s.list_rows(ui, self.automations)));
        view = view.children(publishers::installed(ui, s));
        if s.can_remove && !s.builtin() {
            let remove = Call::Delete(s.path())
                .returning(SettingsTab::Plugins)
                .confirm(
                    format!("Remove {}?", s.name),
                    removal_preview(self.automations),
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

fn removal_preview(automations: Option<usize>) -> String {
    let impact = match automations {
        Some(0) => "Chats using its tools will lose access.".to_owned(),
        Some(1) => "This will also delete 1 automation that uses the plugin.".to_owned(),
        Some(n) => format!("This will also delete {n} automations that use the plugin."),
        None => "Any automations that use the plugin will also be deleted.".to_owned(),
    };
    format!("This removes the plugin from every machine. {impact}")
}

fn installed(call: Call, setup: Setup) -> Action {
    Action::with_client(move |pane, client, cx| {
        let call = call.clone();
        let skip = matches!(setup, Setup::SkipSignIn);
        let spec = match &setup {
            Setup::Account(spec) => Some(spec.clone()),
            _ => None,
        };
        pane.run(
            cx,
            async move {
                let server: Server = call.send(&client).await?;
                anyhow::ensure!(!server.builtin(), "Expected a managed plugin");
                Ok(Detail::load(&client, server, spec).await)
            },
            move |pane, detail, cx| {
                let next = if skip { None } else { detail.setup() };
                if skip || next.is_some() {
                    pane.offered_setups.insert(detail.server.id.clone());
                }
                pane.history.visit(Page::Plugin(detail.server.id.clone()));
                pane.reset_page();
                pane.display(Box::new(detail), cx);
                pane.changed(cx);
                if let Some(action) = next {
                    action.invoke(pane, cx);
                }
            },
        );
    })
}
