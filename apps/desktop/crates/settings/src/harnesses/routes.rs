use super::*;
use crate::routes::Grants;
pub(super) use crate::routes::Roster;
use anyhow::{Context as _, ensure};
use serde::de::DeserializeOwned;
use std::rc::Rc;

#[derive(Clone)]
struct AccountRequest {
    machine: String,
    harness: String,
}

impl SettingsPane {
    pub(crate) fn current_host(&self) -> Option<Host> {
        self.harness_routes.current(self.client()?)
    }

    pub fn open_harness_accounts(
        &mut self,
        machine_id: &str,
        harness_id: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        window.focus(&self.focus, cx);
        self.open_accounts(
            AccountRequest {
                machine: machine_id.into(),
                harness: harness_id.into(),
            },
            cx,
        );
    }

    fn open_accounts(&mut self, request: AccountRequest, cx: &mut Context<Self>) {
        if self.busy() {
            self.error = Some("Finish the current action before opening accounts.".into());
            cx.notify();
            return;
        }
        let Some(client) = self.client() else {
            self.show_harness(request.harness, cx);
            return;
        };
        let grants = self.harness_routes.grants(client);
        self.history.visit(Page::Tab(SettingsTab::Harnesses));
        self.reset_page();
        self.error = None;
        let target = request.clone();
        self.loading = Some(desktop_ui::run(
            cx,
            async move { target.resolve(grants).await },
            move |pane, result, cx| {
                pane.loading = None;
                match result {
                    Ok(page)
                        if pane
                            .client()
                            .is_some_and(|client| page.connected_to(client)) =>
                    {
                        pane.navigate(Page::HarnessAccounts(page), cx)
                    }
                    _ => pane.display(Box::new(request), cx),
                }
            },
        ));
        cx.notify();
    }

    pub fn set_harness_routes(&mut self, peers: Vec<(String, Client)>, cx: &mut Context<Self>) {
        if self.machine.is_none() {
            return;
        }
        let changed = self.harness_routes.replace(peers);
        if let Page::HarnessAccounts(page) = &self.history.current
            && !page.host.connected()
        {
            self.chooser = None;
            self.form = None;
            self.confirmation = None;
            self.loading = None;
            self.poll = None;
            self.screen = None;
            self.focus_pending = true;
            self.error =
                Some("This machine disconnected. Go back and select a connected machine.".into());
        }
        if changed && matches!(self.history.current, Page::Plugin(_)) {
            self.refresh(cx);
        }
        cx.notify();
    }
}

impl AccountRequest {
    fn valid(&self) -> bool {
        valid_id(&self.machine) && valid_id(&self.harness)
    }

    async fn resolve(&self, grants: Option<Grants>) -> Result<AccountPage> {
        let grants = grants.context("Machine unavailable")?;
        ensure!(self.valid(), "Invalid account request");
        if grants.source.id == self.machine {
            return Ok(AccountPage::new(grants.source, &self.harness));
        }
        let roster = grants.source.roster().await?;
        self.peer(&grants, &roster).context("Machine unavailable")
    }

    fn peer(&self, grants: &Grants, roster: &Roster) -> Option<AccountPage> {
        let machine = roster
            .machines()
            .find(|machine| machine.id == self.machine)?;
        let host = grants.destination(roster, machine)?;
        Some(AccountPage::new(host, &self.harness))
    }
}

impl Screen for AccountRequest {
    fn title(&self) -> Option<&str> {
        Some("Accounts")
    }

    fn body(&self, ui: &Ui) -> Div {
        if !self.valid() {
            return ui.empty("This account request is invalid.");
        }
        let request = self.clone();
        let retry = Action::new(move |pane, cx| pane.open_accounts(request.clone(), cx));
        ui.line(
            "Couldn’t Open Accounts",
            "Connect to the requested machine and try again.",
        )
        .child(ui.button(
            "connect-machine",
            "Machines…",
            Action::go(Page::Tab(SettingsTab::Machines)),
        ))
        .child(ui.button("retry-route", "Retry", retry))
    }
}

impl Host {
    pub async fn send<T: DeserializeOwned>(&self, call: Call) -> Result<T> {
        let client = if self.local() {
            self.verify(&Roster::default()).await?.0
        } else {
            self.recheck().await?.1.client
        };
        let value = call.send(&client).await?;
        ensure!(self.connected(), "Machine disconnected");
        Ok(value)
    }

    pub fn then<T: DeserializeOwned + Send + 'static>(
        &self,
        call: Call,
        finish: impl Fn(&mut SettingsPane, T, &mut Context<SettingsPane>) + 'static,
    ) -> Action {
        let host = self.clone();
        let finish = Rc::new(finish);
        Action::new(move |pane, cx| {
            let route = host.clone();
            let call = call.clone();
            let done = finish.clone();
            pane.run(
                cx,
                async move { route.send::<T>(call).await },
                move |pane, value, cx| done(pane, value, cx),
            );
        })
    }

    pub fn save(&self, call: Call) -> Action {
        self.then(call, |pane, _: Value, cx| pane.saved(cx))
    }

    pub fn watch<T: DeserializeOwned + Send + 'static>(
        &self,
        call: Call,
        cx: &mut Context<SettingsPane>,
        ready: impl Fn(&T) -> bool + 'static,
        finish: impl FnOnce(&mut SettingsPane, T, &mut Context<SettingsPane>) + 'static,
    ) -> Task<()> {
        use std::time::{Duration, Instant};
        let host = self.clone();
        cx.spawn(async move |weak, cx| {
            let deadline = Instant::now() + Duration::from_secs(600);
            while host.connected() {
                cx.background_executor().timer(Duration::from_secs(2)).await;
                let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                    let _ = weak.update(cx, |pane, cx| {
                        pane.error = Some(
                            "Couldn’t verify sign-in. Check again or cancel and retry.".into(),
                        );
                        cx.notify();
                    });
                    return;
                };
                if !matches!(weak.read_with(cx, |pane, _| pane.saving), Ok(false)) {
                    continue;
                }
                let route = host.clone();
                let call = call.clone();
                let result = desktop_core::background(async move {
                    tokio::time::timeout(remaining, route.send::<T>(call)).await?
                })
                .await;
                if let Ok(value) = result
                    && ready(&value)
                    && host.connected()
                    && matches!(weak.read_with(cx, |pane, _| pane.saving), Ok(false))
                {
                    let _ = weak.update(cx, |pane, cx| {
                        finish(pane, value, cx);
                        cx.notify();
                    });
                    return;
                }
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(machine: &str, harness: &str) -> AccountRequest {
        AccountRequest {
            machine: machine.into(),
            harness: harness.into(),
        }
    }

    #[tokio::test]
    async fn claude_setup_binds_local_accounts_while_settings_keeps_shared_accounts() {
        let client = Client::new("http://127.0.0.1:4001", None).unwrap();
        let mut routes = HarnessRoutes::default();
        routes.replace(vec![("desk".into(), client.clone())]);
        let host = routes.current(&client).unwrap();
        let setup = AccountPage::claude_setup(host.clone());
        let settings = AccountPage::new(host, "claude-code");
        assert!(matches!(
            settings.account_api().list(),
            Call::PostField(_, _, "accounts")
        ));
        assert!(
            matches!(setup.account_api().list(), Call::Get(path) if path == "/v1/harnesses/claude-code/accounts")
        );
        assert!(!setup.same_account(&settings));
        assert!(setup.connected_to(&client));
        let replacement = Client::new("http://127.0.0.1:4001", None).unwrap();
        assert!(!setup.connected_to(&replacement));
        routes.replace(vec![("desk".into(), replacement.clone())]);
        assert!(!setup.connected_to(&client));
        let relay = Client::remote("http://127.0.0.1:4002", "test".into()).unwrap();
        routes.replace(vec![("guest".into(), relay.clone())]);
        let guest = routes.current(&relay).unwrap();
        assert!(!AccountPage::claude_setup(guest).connected_to(&relay));
    }

    #[tokio::test]
    async fn current_machine_opens_account_management_in_the_harness_scope() {
        let client = Client::new("http://127.0.0.1:4001", None).unwrap();
        let mut routes = HarnessRoutes::default();
        routes.replace(vec![("desk".into(), client.clone())]);
        for (id, scope) in [
            ("codex", Scope::Shared),
            ("pi", Scope::Shared),
            ("opencode", Scope::Shared),
            ("devin", Scope::Shared),
            ("gemini", Scope::Machine { profile: None }),
        ] {
            let page = request("desk", id)
                .resolve(routes.grants(&client))
                .await
                .unwrap();
            assert_eq!(page.host.id, "desk");
            assert_eq!(page.scope, scope);
            assert!(!page.adding_provider);
        }
        assert!(
            request("desk", "..")
                .resolve(routes.grants(&client))
                .await
                .is_err()
        );
        assert!(request("desk", "codex").resolve(None).await.is_err());
    }

    #[test]
    fn shared_accounts_require_the_exact_peer_even_when_other_machines_are_available() {
        let client = Client::new("http://127.0.0.1:4001", None).unwrap();
        let peer = Client::new("http://127.0.0.1:4002", None).unwrap();
        let mut routes = HarnessRoutes::default();
        routes.replace(vec![
            ("desk".into(), client.clone()),
            ("peer".into(), peer.clone()),
        ]);
        let grants = routes.grants(&client).unwrap();
        let roster: Roster = serde_json::from_value(json!({"machines":[
            {"id":"desk","name":"Desk","isCurrent":true,"online":true},
            {"id":"unknown","name":"Peer","isCurrent":false,"online":true},
            {"id":"peer","name":"Peer","isCurrent":false,"online":true}
        ]}))
        .unwrap();
        let target = request("peer", "claude-code");
        let page = target.peer(&grants, &roster).unwrap();
        assert_eq!(page.host.id, "peer");
        assert!(page.connected_to(&client));
        assert!(!page.connected_to(&peer));
        assert!(page.shared());
        for id in ["PEER", "missing", "unknown"] {
            assert!(request(id, "claude-code").peer(&grants, &roster).is_none());
        }
        routes.replace(vec![("desk".into(), client.clone())]);
        assert!(!page.connected_to(&client));
        assert!(target.peer(&grants, &roster).is_none());
    }
}
