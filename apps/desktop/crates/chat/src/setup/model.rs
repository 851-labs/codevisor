use desktop_transcript::question::{Answer, Answers, Request, Setup};
use serde::Deserialize;

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Browser {
    extension_setup_mode: Option<String>,
    #[serde(default)]
    unpacked_extension_installed: bool,
    #[serde(default)]
    chrome_connected: bool,
    chrome_available: Option<bool>,
    extension_flow_supported: Option<bool>,
}

#[derive(PartialEq, Eq)]
pub(super) enum Mode {
    Handoff(Setup),
    Permissions,
    Chrome(Option<Browser>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Action {
    Permissions,
    Extensions,
    WebStore,
}

pub(super) struct Card {
    pub title: &'static str,
    pub detail: String,
    pub action: Option<Action>,
}

impl Mode {
    pub fn new(kind: Setup, remote: bool, mac: bool) -> Self {
        if remote || (kind == Setup::ComputerUse && !mac) {
            return Self::Handoff(kind);
        }
        match kind {
            Setup::ComputerUse => Self::Permissions,
            Setup::Chrome => Self::Chrome(None),
        }
    }

    pub fn watches_chrome(&self) -> bool {
        matches!(self, Self::Chrome(_))
    }

    pub fn configure(&mut self, config: Browser) -> bool {
        let Self::Chrome(current) = self else {
            return false;
        };
        if current.as_ref() == Some(&config) {
            return false;
        }
        *current = Some(config);
        true
    }

    pub fn connected(&self) -> bool {
        matches!(self, Self::Chrome(Some(config)) if config.chrome_connected)
    }

    pub fn card(&self, machine: &str) -> Card {
        let permissions = "Allow Computer Use";
        let chrome = "Connect Chrome";
        match self {
            Self::Handoff(kind) => {
                let (title, task) = match kind {
                    Setup::ComputerUse => (permissions, "set up Computer Use"),
                    Setup::Chrome => (chrome, "connect Chrome"),
                };
                Card {
                    title,
                    detail: format!("Open Codevisor on {machine} to {task}."),
                    action: None,
                }
            }
            Self::Permissions => Card {
                title: permissions,
                detail: format!(
                    "Codevisor needs Accessibility and Screen Recording on {machine} to use your Mac."
                ),
                action: Some(Action::Permissions),
            },
            Self::Chrome(None) => Card {
                title: chrome,
                detail: "Checking Chrome setup…".into(),
                action: None,
            },
            Self::Chrome(Some(config)) => {
                let available = config.chrome_available != Some(false)
                    && config.extension_flow_supported != Some(false);
                if config.chrome_connected || !available {
                    return Card {
                        title: chrome,
                        detail: if config.chrome_connected {
                            "Chrome connected".into()
                        } else {
                            format!("Chrome extension setup is unavailable on {machine}.")
                        },
                        action: None,
                    };
                }
                if config.extension_setup_mode.as_deref() == Some("webStore") {
                    return Card {
                        title: "Add Codevisor to Chrome",
                        detail: if config.unpacked_extension_installed {
                            "Remove the old Codevisor extension first.".into()
                        } else {
                            "Let Codevisor work in your signed-in Chrome.".into()
                        },
                        action: Some(Action::WebStore),
                    };
                }
                Card {
                    title: chrome,
                    detail: format!(
                        "Add the Codevisor extension to Chrome on {machine} so Codevisor can use your browser."
                    ),
                    action: Some(Action::Extensions),
                }
            }
        }
    }
}

pub(super) fn permission_answer(request: &Request, confirmed: bool) -> Option<Answers> {
    if !confirmed || request.setup() != Some(Setup::ComputerUse) {
        return None;
    }
    let spec = request.questions.first()?;
    let label = spec
        .options
        .first()
        .map_or("Continue", |option| &option.label);
    Some(Answers::from([(
        spec.id.clone(),
        Answer {
            answers: vec![label.to_owned()],
            note: None,
        },
    )]))
}
