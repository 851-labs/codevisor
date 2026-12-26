mod archive;
mod computer;
mod model;
#[cfg(test)]
mod tests;
mod view;

use self::{
    archive::Archive,
    model::{Action, Card, Mode},
};
use crate::ChatPane;
use desktop_core::{
    Client, background,
    browser_use::{Configuration as Browser, Destination},
};
use desktop_transcript::question::Setup;
use desktop_ui::run;
use gpui::{Context, FocusHandle, Task, Window};
use std::time::Duration;

enum Presentation {
    Current(Mode),
    RetryingChrome,
}

impl Presentation {
    fn card(&self, machine: &str) -> Card {
        let Self::Current(setup) = self else {
            return Card {
                title: "Connect Chrome",
                detail: "Couldn’t load Chrome setup. Retrying…".into(),
                action: None,
            };
        };
        let mut card = setup.card(machine);
        let Mode::Chrome(Some(config)) = setup else {
            return card;
        };
        if config.chrome_connected {
            return card;
        }
        if config.chrome_available == Some(false) {
            card.detail = format!("Chrome is unavailable on {machine}.");
        }
        match config.managed_available {
            Some(true) => card.detail.push_str(" The managed browser is available."),
            Some(false) => card.detail.push_str(" The managed browser is unavailable."),
            None => {}
        }
        card
    }

    fn connected(&self) -> bool {
        matches!(self, Self::Current(mode) if mode.connected())
    }

    fn update(&mut self, config: Option<Browser>) -> bool {
        match (&mut *self, config) {
            (Self::Current(mode), _) if !mode.watches_chrome() => false,
            (Self::Current(mode), Some(config)) => mode.configure(config),
            (Self::RetryingChrome, None) => false,
            (_, config) => {
                *self = match config {
                    Some(config) => Self::Current(Mode::Chrome(Some(config))),
                    None => Self::RetryingChrome,
                };
                true
            }
        }
    }

    fn allows(&self, destination: Destination) -> bool {
        let Self::Current(Mode::Chrome(Some(config))) = self else {
            return false;
        };
        if config.chrome_connected || !config.supports_setup() {
            return false;
        }
        match destination {
            Destination::WebStore => config.web_store(),
            Destination::Extensions | Destination::Folder => !config.web_store(),
            Destination::Installer => false,
        }
    }
}

pub(crate) struct Flow {
    mode: Presentation,
    machine: String,
    focus: FocusHandle,
    sheet: Option<Sheet>,
    error: Option<String>,
    opening: Option<Task<()>>,
    _machine: Task<()>,
    watch: Option<Task<()>>,
}

enum Sheet {
    Permissions {
        confirmed: bool,
    },
    Extensions {
        opened: bool,
        archive: Option<Archive>,
        loading: Option<Task<()>>,
    },
}

impl Flow {
    pub fn new(kind: Setup, client: Client, cx: &mut Context<ChatPane>) -> Self {
        let remote = client.is_remote();
        let mode = Mode::new(kind, remote);
        let watch = mode
            .watches_chrome()
            .then(|| watch_chrome(client.clone(), Duration::ZERO, cx));
        let name = run(
            cx,
            async move { client.verified_machine().await },
            move |pane, info, cx| {
                let Some(flow) = &mut pane.setup else { return };
                if kind == Setup::ComputerUse {
                    let platform = info.as_ref().ok().map(|host| host.platform.as_str());
                    let mode = Mode::computer(platform, remote, cfg!(target_os = "macos"));
                    flow.mode = Presentation::Current(
                        if mode == Mode::Permissions
                            && pane.question.as_ref().is_none_or(|draft| {
                                model::permission_answer(&draft.request, true).is_none()
                            })
                        {
                            Mode::InvalidRequest
                        } else {
                            mode
                        },
                    );
                }
                if let Ok(info) = info
                    && !info.name.trim().is_empty()
                {
                    flow.machine = info.name;
                }
                pane.invalidate_question(false, cx);
            },
        );
        Self {
            mode: Presentation::Current(mode),
            machine: "the machine running this chat".into(),
            focus: cx.focus_handle(),
            sheet: None,
            error: None,
            opening: None,
            _machine: name,
            watch,
        }
    }

    fn update_chrome(&mut self, config: Option<Browser>) -> bool {
        if !self.mode.update(config) {
            return false;
        }
        self.error = None;
        if matches!(self.sheet, Some(Sheet::Extensions { .. }))
            && !self.mode.connected()
            && !self.mode.allows(Destination::Extensions)
        {
            self.sheet = None;
        }
        true
    }

    pub fn focused(&self, window: &Window, cx: &gpui::App) -> bool {
        self.focus.contains_focused(window, cx)
    }

    pub fn answer_failed(&mut self) {
        if let Some(Sheet::Permissions { confirmed }) = &mut self.sheet {
            *confirmed = false;
            self.error =
                Some("Couldn’t confirm the retry. Check the request before trying again.".into());
        }
    }
}

const CHROME_POLL: Duration = Duration::from_secs(2);

fn watch_chrome(client: Client, mut delay: Duration, cx: &mut Context<ChatPane>) -> Task<()> {
    cx.spawn(async move |weak, cx| {
        loop {
            if !delay.is_zero() {
                cx.background_executor().timer(delay).await;
            }
            let client = client.clone();
            let result = background(async move { Browser::load(&client).await }).await;
            let watching = weak.update(cx, |pane, cx| {
                let Some(flow) = &mut pane.setup else {
                    return false;
                };
                if flow.update_chrome(result.ok()) {
                    pane.invalidate_question(false, cx);
                    cx.notify();
                }
                true
            });
            if !matches!(watching, Ok(true)) {
                break;
            }
            delay = CHROME_POLL;
        }
    })
}

impl ChatPane {
    fn start_setup(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(flow) = &mut self.setup else { return };
        if self.busy.is_some() || flow.opening.is_some() || flow.sheet.is_some() {
            return;
        }
        let Some(action) = flow.mode.card(&flow.machine).action else {
            return;
        };
        flow.error = None;
        flow.sheet = Some(match action {
            Action::CheckHost => {
                self.setup = Some(Flow::new(Setup::ComputerUse, self.api.client.clone(), cx));
                self.invalidate_question(false, cx);
                cx.notify();
                return;
            }
            Action::WebStore => return self.open_chrome(Destination::WebStore, cx),
            Action::Permissions => Sheet::Permissions { confirmed: false },
            Action::Extensions => {
                let client = self.api.client.clone();
                let loading = run(cx, Archive::load(client), |pane, result, _| {
                    if let Some(Sheet::Extensions {
                        archive, loading, ..
                    }) = pane.setup.as_mut().and_then(|flow| flow.sheet.as_mut())
                    {
                        *archive = result.ok();
                        *loading = None;
                    }
                });
                Sheet::Extensions {
                    opened: false,
                    archive: None,
                    loading: Some(loading),
                }
            }
        });
        flow.focus.focus(window, cx);
        cx.notify();
    }

    fn open_chrome(&mut self, destination: Destination, cx: &mut Context<Self>) {
        let Some(flow) = &mut self.setup else { return };
        if flow.opening.is_some() || !flow.mode.allows(destination) || self.busy.is_some() {
            return;
        }
        flow.error = None;
        flow.watch = None;
        let client = self.api.client.clone();
        flow.opening = Some(run(
            cx,
            async move { destination.open(&client).await },
            move |pane, result, cx| {
                let Some(flow) = &mut pane.setup else { return };
                flow.opening = None;
                flow.watch = Some(watch_chrome(pane.api.client.clone(), CHROME_POLL, cx));
                match result {
                    Ok(config) => {
                        flow.update_chrome(Some(config));
                        if destination == Destination::Extensions
                            && let Some(Sheet::Extensions { opened, .. }) = &mut flow.sheet
                        {
                            *opened = true;
                        }
                    }
                    Err(error) => flow.error = Some(error.to_string()),
                }
                pane.invalidate_question(false, cx);
            },
        ));
        self.invalidate_question(false, cx);
        cx.notify();
    }

    fn setup_continue(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(flow) = &mut self.setup else { return };
        if self.busy.is_some() || flow.opening.is_some() || self.question.is_none() {
            return;
        }
        match &flow.sheet {
            Some(Sheet::Permissions { confirmed: true }) => {
                self.retry_computer_use(window, cx);
            }
            Some(Sheet::Extensions { .. }) if flow.mode.connected() => {
                flow.sheet = None;
                self.focus_editor(window, cx);
                cx.notify();
            }
            _ => {}
        }
    }

    fn decline_setup(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.setup.is_some() {
            self.respond(None, window, cx);
        }
    }
}

#[cfg(test)]
mod availability_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_managed_browser_neither_connects_chrome_nor_grants_extension_setup() {
        let mut mode = Presentation::Current(Mode::Chrome(None));
        let mut config = json!({
            "chromeAvailable": false,
            "managedAvailable": true,
            "extensionSetupMode": "webStore"
        });
        let decode =
            |value: &serde_json::Value| Some(serde_json::from_value(value.clone()).unwrap());
        mode.update(decode(&config));
        let card = mode.card("Studio");
        assert_eq!(card.action, None);
        assert_eq!(
            card.detail,
            "Chrome is unavailable on Studio. The managed browser is available."
        );
        assert!(!mode.connected());
        assert!(!mode.allows(Destination::WebStore));

        config["chromeAvailable"] = json!(true);
        mode.update(decode(&config));
        assert_eq!(mode.card("Studio").action, Some(Action::WebStore));
        assert!(mode.allows(Destination::WebStore));
        assert!(!mode.allows(Destination::Folder));
        mode.update(None);
        assert_eq!(mode.card("Studio").action, None);
        assert!(!mode.allows(Destination::WebStore));

        config["chromeConnected"] = json!(true);
        mode.update(decode(&config));
        assert!(mode.connected());
        assert_eq!(mode.card("Studio").detail, "Chrome connected");
        assert!(!mode.allows(Destination::WebStore));
    }

    #[test]
    fn missing_managed_status_is_distinct_from_unavailable() {
        let mut mode = Presentation::Current(Mode::Chrome(None));
        let mut config = json!({"extensionFlowSupported":false});
        mode.update(Some(serde_json::from_value(config.clone()).unwrap()));
        assert_eq!(
            mode.card("Studio").detail,
            "Chrome extension setup is unavailable on Studio."
        );
        config["managedAvailable"] = json!(false);
        mode.update(Some(serde_json::from_value(config).unwrap()));
        assert!(
            mode.card("Studio")
                .detail
                .ends_with("The managed browser is unavailable.")
        );
        assert!(!mode.allows(Destination::Extensions));
    }
}
