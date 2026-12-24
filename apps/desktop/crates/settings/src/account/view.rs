use super::*;
use profile::{Agent, Agents, Connection, Failure, Provider, State, User};

impl Screen for Arc<Account> {
    fn body(&self, ui: &Ui) -> Div {
        let mut view = ui.stack().child(self.identity(ui));
        if let State::Verified(profile) = self.state() {
            view = view.child(providers(ui, &profile.providers));
            if let Some(agents) = &profile.agents
                && ui
                    .pane
                    .features(ui.cx)
                    .is_some_and(FeatureFlags::connected_agents)
            {
                view = view.child(self.agents(ui, agents));
            }
        }
        view.child(connection(ui, self.connection.as_ref()))
    }
}

impl Account {
    fn identity(&self, ui: &Ui) -> Div {
        let open = Action::event(SettingsEvent::Account);
        let row = match self.state() {
            State::SignedOut => {
                let sign_in = ui.link(
                    "profile-account",
                    "Sign In",
                    "Connect to your machines from anywhere.",
                    open,
                );
                return ui.section("Account", vec![sign_in]);
            }
            State::Verifying => ui.line("Codevisor Account", "Checking your Cloud session…"),
            State::Failed(Failure::Expired) => ui.line(
                "Your Cloud session has expired.",
                "Open your account to reconnect.",
            ),
            State::Failed(Failure::Unavailable) => {
                retry(ui, "session", "Couldn’t verify your Cloud session.")
            }
            State::Verified(profile) => user(ui, &profile.user),
        };
        let manage = ui.link("profile-account", "Manage Account", "", open);
        ui.section("Account", vec![row, manage])
    }

    fn agents(self: &Arc<Self>, ui: &Ui, listing: &Lookup<Agents>) -> Div {
        let rows = match listing.get() {
            None => vec![ui.empty("Loading connected agents…")],
            Some(Err(())) => vec![retry(ui, "agents", "Couldn’t load connected agents.")],
            Some(Ok(agents)) => self.agent_rows(ui, agents),
        };
        ui.section("Connected Agents", rows)
    }

    fn agent_rows(self: &Arc<Self>, ui: &Ui, agents: &Agents) -> Vec<Div> {
        let mut rows = vec![];
        if let Some(url) = agents.mcp_url.as_ref().filter(|url| action::safe_link(url)) {
            let copy = self.agent_action(Action::copy(url.clone(), "MCP URL copied."));
            rows.push(
                ui.line("MCP URL", "Add it to Claude, ChatGPT, or any MCP client.")
                    .child(ui.button("copy-mcp", "Copy URL", copy)),
            );
        }
        for agent in &agents.apps {
            let row = ui.line(
                agent.name.clone(),
                agent.connected_at.clone().unwrap_or_default(),
            );
            if !agent.can_disconnect() {
                rows.push(row.child(ui.note("Unavailable")));
                continue;
            }
            rows.push(row.child(ui.button(
                agent.client_id.clone(),
                "Disconnect…",
                self.disconnect(agent),
            )));
        }
        if agents.apps.is_empty() {
            rows.push(ui.empty("No agents are connected."));
        }
        rows
    }

    fn agent_action(self: &Arc<Self>, action: Action) -> Action {
        let scope = Arc::downgrade(self);
        Action::new(move |pane, cx| {
            if scope.upgrade().is_some()
                && pane
                    .features(cx)
                    .is_some_and(FeatureFlags::connected_agents)
            {
                action.invoke(pane, cx);
            }
        })
    }

    fn disconnect(self: &Arc<Self>, agent: &Agent) -> Action {
        let id = agent.client_id.clone();
        let scope = Arc::downgrade(self);
        let disconnect = Action::new(move |pane, cx| {
            let Some(request) = Self::disconnect_request(&scope, &id) else {
                return;
            };
            let scope = scope.clone();
            pane.run(
                cx,
                async move {
                    Ok(request
                        .send()
                        .await
                        .is_ok_and(|response| response.status().is_success()))
                },
                move |pane, success, cx| {
                    if scope.upgrade().is_none() {
                        return;
                    }
                    if success {
                        pane.saved(cx);
                    } else {
                        pane.error = Some("Couldn’t disconnect this agent. Try again.".into());
                    }
                },
            );
        });
        let confirm = self.agent_action(disconnect).confirm(
            format!("Disconnect {}?", agent.name),
            "This agent will lose access to your machines.",
            "Disconnect",
        );
        self.agent_action(confirm)
    }
}

fn user(ui: &Ui, user: &User) -> Div {
    let name = user
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let email = user
        .email
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    ui.line(
        name.unwrap_or("Codevisor Account").to_owned(),
        email.unwrap_or("Signed in").to_owned(),
    )
}

fn providers(ui: &Ui, listing: &Lookup<Vec<Provider>>) -> Div {
    let rows = match listing.get() {
        None => vec![ui.empty("Loading connected accounts…")],
        Some(Err(())) => vec![retry(ui, "links", "Couldn’t load connected accounts.")],
        Some(Ok(linked)) => {
            let mut rows: Vec<_> = Provider::names(linked)
                .map(|name| ui.line(name, "").child(ui.note("Connected")))
                .collect();
            if rows.is_empty() {
                rows.push(ui.empty("No connected accounts."));
            }
            rows
        }
    };
    ui.section("Connected Accounts", rows)
}

fn connection(ui: &Ui, status: Option<&Lookup<Connection>>) -> Div {
    let Some(status) = status else {
        return ui.section(
            "Machine Connection",
            vec![ui.connect("Manage connections to your machines.")],
        );
    };
    let mut rows = vec![];
    match status.get() {
        None => rows.push(ui.empty("Checking this machine’s Cloud connection…")),
        Some(Err(())) => rows.push(retry(
            ui,
            "cloud-status",
            "Couldn’t check this machine’s Cloud connection.",
        )),
        Some(Ok(connection)) => {
            let status = if connection.connected {
                "Connected"
            } else {
                "Disconnected"
            };
            let state = connection
                .state
                .as_deref()
                .filter(|s| !s.eq_ignore_ascii_case(status))
                .unwrap_or_default();
            rows.push(ui.line("Codevisor Cloud", state.to_owned()).child(status));
            if let Some(manager) = &connection.managed_by {
                rows.push(ui.line("Managed by", "").child(manager.clone()));
            }
        }
    }
    rows.push(ui.link(
        "manage-cloud",
        "Manage Connections",
        "",
        Action::go(Page::Tab(SettingsTab::Machines)),
    ));
    ui.section("Machine Connection", rows)
}

fn retry(ui: &Ui, id: &'static str, title: &'static str) -> Div {
    ui.line(title, "")
        .child(ui.button(id, "Retry", Action::new(SettingsPane::refresh)))
}
