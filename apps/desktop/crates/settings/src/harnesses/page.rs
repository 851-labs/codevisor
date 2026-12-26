use super::*;
use gpui_kit_assets::IconName;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct AccountPage {
    pub(super) host: Host,
    pub(super) id: String,
    pub(super) scope: Scope,
    pub(crate) adding_provider: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum Scope {
    Shared,
    ClaudeSetup,
    Machine { profile: Option<String> },
}

struct Sheet {
    page: AccountPage,
    title: String,
    roster: routes::Roster,
    content: Content,
}

enum Content {
    Accounts(Box<Harness>),
    Providers(Box<providers::Providers>),
    Devin(devin::Credentials),
    NotRequired,
    Unavailable,
    Failed(String),
}

impl AccountPage {
    pub(super) fn claude_setup(host: Host) -> Self {
        Self {
            host,
            id: "claude-code".into(),
            scope: Scope::ClaudeSetup,
            adding_provider: false,
        }
    }

    pub(super) fn account_api(&self) -> AccountApi {
        match self.scope {
            Scope::Shared => AccountApi::new(&self.id),
            Scope::Machine { .. } | Scope::ClaudeSetup => AccountApi::machine(&self.id),
        }
    }

    pub(super) fn current_in(&self, pane: &SettingsPane) -> bool {
        matches!(&pane.history.current, Page::HarnessAccounts(page) if self.same_account(page))
            && pane
                .client()
                .is_some_and(|client| self.connected_to(client))
    }

    pub(super) fn new(host: Host, id: &str) -> Self {
        let shared = Self::shares_accounts(id);
        Self {
            host,
            id: id.into(),
            adding_provider: false,
            scope: if shared {
                Scope::Shared
            } else {
                Scope::Machine { profile: None }
            },
        }
    }

    pub(super) fn shares_accounts(id: &str) -> bool {
        AccountApi::new(id).shared_accounts() || matches!(id, "pi" | "opencode" | "devin")
    }

    pub fn machine_profile(&self, id: String) -> Self {
        Self {
            adding_provider: false,
            scope: Scope::Machine { profile: Some(id) },
            ..self.clone()
        }
    }

    pub fn shared(&self) -> bool {
        self.scope == Scope::Shared
    }

    pub(super) fn same_account(&self, other: &Self) -> bool {
        self.host == other.host && self.id == other.id && self.scope == other.scope
    }

    pub(super) fn connected_to(&self, client: &Client) -> bool {
        self.host.connected()
            && self.host.belongs_to(client.connection_id())
            && (self.scope != Scope::ClaudeSetup || self.host.local() && self.id == "claude-code")
    }

    pub fn open(self) -> Action {
        Action::go(Page::HarnessAccounts(self))
    }

    pub fn sign_in(mut self) -> Action {
        if matches!(self.id.as_str(), "pi" | "opencode") {
            self.adding_provider = true;
            return self.open();
        }
        if self.id == "devin" {
            return self.open();
        }
        Action::with_client(move |pane, client, cx| {
            let page = self.clone();
            pane.history.visit(Page::HarnessAccounts(page.clone()));
            pane.reset_page();
            pane.error = None;
            pane.run(
                cx,
                async move { Ok(page.sheet(&client).await) },
                |pane, sheet, cx| {
                    if !sheet.page.current_in(pane) {
                        return;
                    }
                    let start = sheet.requested_sign_in();
                    pane.display(Box::new(sheet), cx);
                    if let Some(start) = start {
                        start.invoke(pane, cx);
                    }
                },
            );
        })
    }

    pub(crate) async fn load(&self, client: &Client) -> Result<Box<dyn Screen>> {
        Ok(Box::new(self.sheet(client).await))
    }

    async fn sheet(&self, client: &Client) -> Sheet {
        let mut title = "Accounts".to_owned();
        let mut page = self.clone();
        let (roster, content) = match page.server(client).await {
            Ok((roster, server)) => (roster, page.content(&server, &mut title).await),
            Err(error) => (routes::Roster::default(), Err(error)),
        };
        Sheet {
            page,
            title,
            roster,
            content: content
                .unwrap_or_else(|error| Content::Failed(action::failure(&error, "load accounts"))),
        }
    }

    async fn server(&mut self, client: &Client) -> Result<(routes::Roster, Client)> {
        anyhow::ensure!(self.connected_to(client), "Machine changed");
        if !self.host.current() {
            let (roster, target) = self.host.recheck().await?;
            if let Some(machine) = roster.machines().find(|machine| machine.id == self.host.id) {
                self.host.name.clone_from(&machine.name);
            }
            return Ok((roster, target.client));
        }
        let roster = self.host.roster().await.unwrap_or_default();
        let (server, name) = self.host.verify(&roster).await?;
        if !name.trim().is_empty() {
            self.host.name = name;
        }
        Ok((roster, server))
    }

    async fn content(&self, server: &Client, title: &mut String) -> Result<Content> {
        let mut harness = Harness::find(server, &self.id).await?;
        *title = format!("{} Accounts", harness.name);
        if self.id == "devin" {
            return Ok(Content::Devin(devin::Credentials::load(&self.host).await?));
        }
        if !harness.ready() || harness.busy() {
            return Ok(Content::Unavailable);
        }
        if matches!(self.id.as_str(), "pi" | "opencode") {
            return Ok(Content::Providers(Box::new(
                providers::Providers::load(self, &self.id).await?,
            )));
        }
        let Some(auth) = harness.auth.as_mut().filter(|auth| auth.required()) else {
            return Ok(Content::NotRequired);
        };
        auth.load(self, server.is_remote()).await?;
        Ok(Content::Accounts(Box::new(harness)))
    }
}

impl Sheet {
    fn requested_sign_in(&self) -> Option<Action> {
        if !self.page.host.connected() {
            return None;
        }
        let Content::Accounts(harness) = &self.content else {
            return None;
        };
        let auth = harness.auth.as_ref()?;
        if !self.page.shared() && !auth.machine_sign_in_needed() {
            return None;
        }
        auth.requested_sign_in(harness, &self.page)
    }

    fn heading(&self, ui: &Ui) -> Div {
        let machine = &self.page.host.name;
        let hosts = ui
            .pane
            .client()
            .map(|client| self.roster.hosts(&ui.pane.harness_routes, client))
            .unwrap_or_default();
        let selectable = self.page.scope != Scope::ClaudeSetup
            && hosts.iter().any(|host| host != &self.page.host);
        let scope = if self.page.shared() {
            format!("Shared accounts · {machine}")
        } else {
            format!("Accounts on {machine}")
        };
        let mut heading = row()
            .gap(px(8.))
            .child(icon(IconName::Monitor, 16.))
            .child(div().flex_1().min_w_0().truncate().child(scope));
        if selectable {
            let items = hosts
                .into_iter()
                .map(|host| {
                    let selected = host == self.page.host;
                    let label = host.name.clone();
                    let mut page = AccountPage::new(host, &self.page.id);
                    if !self.page.shared() {
                        page.scope = Scope::Machine { profile: None };
                    }
                    (label, selected, page.open())
                })
                .collect();
            heading = heading.child(ui.named_menu(
                "account-machine",
                "Machine",
                format!("Choose machine, {machine}"),
                items,
            ));
        }
        if matches!(self.page.id.as_str(), "pi" | "opencode") {
            let mut other = self.page.clone();
            other.adding_provider = false;
            let label = if self.page.shared() {
                other.scope = Scope::Machine { profile: None };
                "Machine Providers"
            } else {
                other.scope = Scope::Shared;
                "Shared Providers"
            };
            heading = heading.child(ui.button("provider-scope", label, other.open()));
        }
        heading
    }

    fn unavailable(&self, ui: &Ui, detail: &str) -> Div {
        let retry = ui.button(
            "retry-accounts",
            "Retry",
            Action::new(SettingsPane::refresh),
        );
        ui.section(
            "",
            vec![
                ui.line("Couldn’t Load Accounts", detail.to_owned())
                    .child(retry),
            ],
        )
    }
}

impl Screen for Sheet {
    fn choices(&self) -> Option<&dyn chooser::Source> {
        match &self.content {
            Content::Providers(providers) if self.page.host.connected() => providers.choices(),
            _ => None,
        }
    }

    fn title(&self) -> Option<&str> {
        Some(&self.title)
    }

    fn body(&self, ui: &Ui) -> Div {
        if !self.page.host.connected() {
            return ui.empty("Go back and select a connected machine.");
        }
        let body = match &self.content {
            Content::Accounts(harness) => {
                let Some(auth) = &harness.auth else {
                    return ui.empty("No accounts available");
                };
                auth.section(ui, harness, &self.page)
            }
            Content::Providers(providers) => providers.body(ui, &self.page),
            Content::Devin(credentials) => credentials.body(ui, &self.page.host),
            Content::NotRequired => {
                ui.empty("This harness doesn’t require a sign-in on this machine.")
            }
            Content::Unavailable => self.unavailable(
                ui,
                "Check that this harness is installed and ready on the selected machine.",
            ),
            Content::Failed(message) => self.unavailable(ui, message),
        };
        ui.stack().child(self.heading(ui)).child(body)
    }
}
