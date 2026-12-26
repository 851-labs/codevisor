use desktop_core::browser_use::Configuration as Browser;
use desktop_transcript::question::{Answer, Answers, Request, Setup};
use desktop_ui::permissions::ComputerUseHost;

#[derive(PartialEq, Eq)]
pub(super) enum Mode {
    Handoff(Setup),
    CheckingHost,
    HostUnavailable,
    Unsupported,
    InvalidRequest,
    Permissions,
    Chrome(Option<Browser>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Action {
    CheckHost,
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
    pub fn new(kind: Setup, remote: bool) -> Self {
        match kind {
            Setup::ComputerUse => Self::CheckingHost,
            Setup::Chrome if remote => Self::Handoff(kind),
            Setup::Chrome => Self::Chrome(None),
        }
    }

    pub fn computer(platform: Option<&str>, remote: bool, mac: bool) -> Self {
        if platform.is_none_or(|name| name.trim().is_empty()) {
            return Self::HostUnavailable;
        }
        match ComputerUseHost::resolve(platform, remote, mac) {
            ComputerUseHost::LocalMac => Self::Permissions,
            ComputerUseHost::RemoteMac => Self::Handoff(Setup::ComputerUse),
            ComputerUseHost::Other => Self::Unsupported,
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
            Self::CheckingHost => Card {
                title: permissions,
                detail: "Checking which Mac runs this chat…".into(),
                action: None,
            },
            Self::HostUnavailable => Card {
                title: permissions,
                detail: "Couldn’t verify the machine running this chat.".into(),
                action: Some(Action::CheckHost),
            },
            Self::Unsupported => Card {
                title: permissions,
                detail: format!("This request needs macOS permissions, but {machine} isn’t a Mac."),
                action: None,
            },
            Self::InvalidRequest => Card {
                title: permissions,
                detail: format!("Open Codevisor on {machine} to review this request."),
                action: None,
            },
            Self::Permissions => Card {
                title: permissions,
                detail: format!(
                    "Enable Accessibility for the Codevisor app running this chat on {machine}."
                ),
                action: Some(Action::Permissions),
            },
            Self::Chrome(None) => Card {
                title: chrome,
                detail: "Checking Chrome setup…".into(),
                action: None,
            },
            Self::Chrome(Some(config)) => {
                if config.chrome_connected || !config.supports_setup() {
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
                if config.web_store() {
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
    let [spec] = request.questions.as_slice() else {
        return None;
    };
    if !confirmed
        || request.setup() != Some(Setup::ComputerUse)
        || request.approval
        || request.question_id.trim().is_empty()
        || spec.id.trim().is_empty()
        || spec.id == desktop_transcript::question::EXIT_PLAN
        || spec.is_secret
        || spec.is_approval
        || spec.multi_select
        || spec.plugin_setup.is_some()
    {
        return None;
    }
    let label = match spec.options.as_slice() {
        [] => "Continue",
        [option] if !option.label.trim().is_empty() => &option.label,
        _ => return None,
    };
    Some(Answers::from([(
        spec.id.clone(),
        Answer {
            answers: vec![label.to_owned()],
            note: None,
        },
    )]))
}
