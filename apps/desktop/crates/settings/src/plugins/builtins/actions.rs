use super::*;
use desktop_ui::permissions::PermissionLink;

#[derive(Clone, Copy)]
pub(super) enum Request {
    Install(Destination),
    Permission(PermissionLink),
    Toggle(Switch),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Operation {
    OpenInstaller(Destination),
    OpenSettings(PermissionLink),
    SetEnabled(bool),
    ClearOverride,
}

impl Target {
    pub(super) fn action(&self, ui: &Ui, request: Request) -> Action {
        let target = self.clone();
        let page = ui.pane.history.current.clone();
        Action::new(move |pane, cx| {
            if pane.history.current != page || pane.loading.is_some() {
                return;
            }
            if !target.active(pane) {
                pane.error = Some("This machine disconnected. Refresh and try again.".into());
                return;
            }
            let work = target.clone();
            let target = target.clone();
            pane.run(
                cx,
                async move { Ok(work.perform(request).await) },
                move |pane, result, cx| target.finish(request, result, pane, cx),
            );
        })
    }

    pub(super) fn active(&self, pane: &SettingsPane) -> bool {
        self.host.connected()
            && pane
                .client()
                .is_some_and(|client| self.host.belongs_to(client.connection_id()))
    }

    async fn perform(&self, request: Request) -> Result<Option<Operation>> {
        let (roster, verified) = probe(self.host.recheck()).await?;
        if !self.still_named(&roster) {
            return Ok(None);
        }
        let (state, setup) = tokio::try_join!(self.availability(&verified.client), async {
            match request {
                Request::Toggle(_) => Ok(Setup::None),
                _ => Setup::load(self.plugin.tool, &verified).await,
            }
        })?;
        let Some(operation) = request.resolve(self.plugin.tool, state.switch, setup) else {
            return Ok(None);
        };
        ensure!(self.host.connected(), "Machine disconnected");
        self.apply(&verified.client, operation).await?;
        ensure!(self.host.connected(), "Machine disconnected");
        Ok(Some(operation))
    }

    async fn apply(&self, client: &Client, operation: Operation) -> Result<()> {
        match operation {
            Operation::OpenSettings(_) => (),
            Operation::OpenInstaller(destination) => {
                destination.open(client).await?;
            }
            Operation::SetEnabled(enabled) => {
                let updated: Server = client
                    .patch(&self.plugin.path(), &json!({"enabled":enabled}))
                    .await?;
                ensure!(
                    self.plugin.matches(&updated) && updated.enabled == enabled,
                    "Plugin changed"
                );
            }
            Operation::ClearOverride => {
                let path = self.plugin.state_path();
                let state: MachineState = client.put(&path, &json!({"enabled":true})).await?;
                let updated = state.check(&self.host.id, &self.plugin)?;
                ensure!(updated.switch == Switch::On, "Plugin is still disabled");
            }
        }
        Ok(())
    }

    fn finish(
        &self,
        request: Request,
        result: Result<Option<Operation>>,
        pane: &mut SettingsPane,
        cx: &mut Context<SettingsPane>,
    ) {
        let name = &self.host.name;
        if !self.active(pane) {
            pane.reload(cx);
            pane.error =
                Some("The machine connection changed. Check its status and try again.".into());
            return;
        }
        match result {
            Ok(Some(Operation::OpenSettings(link))) => link.open(cx),
            Ok(Some(Operation::OpenInstaller(destination))) => {
                pane.reload(cx);
                pane.message = Some(format!(
                    "Opened the {} on {name}.",
                    installer_name(destination)
                ));
            }
            Ok(Some(Operation::SetEnabled(_) | Operation::ClearOverride)) => pane.saved(cx),
            Ok(None) => {
                pane.reload(cx);
                pane.error = Some(format!(
                    "Setup changed on {name}. Review the refreshed settings and try again."
                ));
            }
            Err(error) => {
                pane.reload(cx);
                let message = action::failure(&error, request.description());
                pane.error = Some(format!("{name} · {message}"));
            }
        }
    }
}

impl Request {
    fn resolve(self, tool: Tool, switch: Switch, setup: Setup) -> Option<Operation> {
        match self {
            Self::Install(expected)
                if tool == Tool::Browser && setup.installer() == Some(expected) =>
            {
                Some(Operation::OpenInstaller(expected))
            }
            Self::Permission(link) if tool == Tool::Computer && setup == Setup::LocalMac => {
                Some(Operation::OpenSettings(link))
            }
            Self::Toggle(expected) if switch == expected => Some(match switch {
                Switch::On => Operation::SetEnabled(false),
                Switch::Off => Operation::SetEnabled(true),
                Switch::Suppressed => Operation::ClearOverride,
            }),
            _ => None,
        }
    }

    fn description(self) -> &'static str {
        match self {
            Self::Install(_) => "open the Chrome extension installer",
            Self::Permission(_) => "open the privacy settings for this Mac",
            Self::Toggle(_) => "change plugin availability",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn install_even_when_off_requires_the_same_current_chrome_offer() {
        let browser = |value| Setup::browser(&serde_json::from_value(value).unwrap());
        let store = browser(json!({"chromeAvailable":true, "extensionSetupMode":"webStore"}));
        let development =
            browser(json!({"chromeAvailable":true, "developmentExtensionPath":"/extension"}));
        let open_store = Request::Install(Destination::WebStore);
        let install = Request::Install(Destination::Installer);
        let resolve = |request: Request, setup| request.resolve(Tool::Browser, Switch::Off, setup);
        assert_eq!(
            resolve(open_store, store),
            Some(Operation::OpenInstaller(Destination::WebStore))
        );
        assert_eq!(
            resolve(install, development),
            Some(Operation::OpenInstaller(Destination::Installer))
        );
        assert_eq!(resolve(open_store, development), None);
        assert_eq!(resolve(install, store), None);
        assert_eq!(
            install.resolve(Tool::Computer, Switch::On, development),
            None
        );
        for setup in [
            Setup::BrowserFailed,
            browser(
                json!({"chromeAvailable":true, "extensionSetupMode":"webStore", "chromeConnected":true}),
            ),
            browser(
                json!({"chromeAvailable":true, "extensionSetupMode":"webStore", "extensionFlowSupported":false}),
            ),
            browser(json!({"chromeAvailable":false, "developmentExtensionPath":"/extension"})),
            browser(json!({"chromeAvailable":true})),
        ] {
            assert_eq!(resolve(open_store, setup), None);
            assert_eq!(resolve(install, setup), None);
        }
    }

    #[test]
    fn only_a_local_mac_can_open_privacy_panes_and_consent_does_not_set_availability() {
        let local = Client::new("http://127.0.0.1:0", None).unwrap();
        let relay = Client::remote("http://127.0.0.1:0", "fixture".into()).unwrap();
        for (host, platform, mac, expected) in [
            (&local, Some("darwin"), true, Setup::LocalMac),
            (&relay, Some("darwin"), true, Setup::RemoteMac),
            (&relay, Some("darwin"), false, Setup::RemoteMac),
            (&local, Some("darwin"), false, Setup::RemoteMac),
            (&local, Some("win32"), true, Setup::None),
            (&relay, Some("linux"), true, Setup::None),
            (&local, None, true, Setup::None),
        ] {
            let setup = Setup::computer(platform, host, mac);
            assert_eq!(setup, expected);
            use desktop_ui::permissions::{ACCESSIBILITY, SCREEN_RECORDING};
            for link in [ACCESSIBILITY, SCREEN_RECORDING] {
                let permission = Request::Permission(link);
                let operation = permission.resolve(Tool::Computer, Switch::Off, setup);
                assert_eq!(
                    operation,
                    (expected == Setup::LocalMac).then_some(Operation::OpenSettings(link))
                );
                assert_eq!(permission.resolve(Tool::Browser, Switch::On, setup), None);
            }
        }
    }

    #[test]
    fn a_switch_only_changes_the_state_the_user_saw() {
        for (displayed, expected) in [
            (Switch::On, Operation::SetEnabled(false)),
            (Switch::Off, Operation::SetEnabled(true)),
            (Switch::Suppressed, Operation::ClearOverride),
        ] {
            let request = Request::Toggle(displayed);
            for current in [Switch::On, Switch::Off, Switch::Suppressed] {
                let operation = request.resolve(Tool::Computer, current, Setup::None);
                assert_eq!(operation, (current == displayed).then_some(expected));
            }
        }
    }
}
