use anyhow::Result;
use desktop_core::Client;
use reqwest::Method;
use serde::Deserialize;
use std::time::Duration;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Desktop {
    pub state: State,
    pub account: String,
    pub system: String,
    pub display: Option<u32>,
    pub busy: Option<String>,
    pub failure: Option<String>,
    pub problem: Option<String>,
    pub missing: Vec<String>,
    pub package_manager: Option<String>,
    pub sudo: Option<String>,
    pub old_desktop: Option<OldDesktop>,
    pub setup_command: Option<String>,
    pub start_at_boot_hint: Option<String>,
    pub starts_at_boot: Option<bool>,
    pub log_hint: Option<String>,
    pub screen: Option<Screen>,
    #[serde(default)]
    pub unmanaged: bool,
    #[serde(default)]
    pub keeps_running: bool,
    #[serde(default)]
    pub unit_owned_by_another: bool,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum State {
    None,
    Running,
    Stopped,
    Outdated,
}

#[derive(Deserialize)]
pub(crate) struct OldDesktop {
    pub units: Vec<String>,
}

#[derive(Deserialize)]
pub(crate) struct Screen {
    pub state: String,
    pub busy: Option<String>,
    pub failure: Option<String>,
    pub problem: Option<String>,
    pub missing: Vec<String>,
    pub sudo: Option<String>,
    pub session: Option<String>,
    pub display: Option<String>,
    #[serde(default)]
    pub others: Vec<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Action {
    SetUp,
    ReplaceOld,
    ReplaceUnmanaged,
    Remove,
    Unshare,
    ShareScreen,
    InstallScreenPackages,
    StopScreen,
}

impl Action {
    pub fn label(self) -> &'static str {
        match self {
            Self::SetUp => "Set Up a Desktop",
            Self::ReplaceOld | Self::ReplaceUnmanaged => "Replace",
            Self::Remove => "Remove Desktop",
            Self::Unshare => "Stop Sharing",
            Self::ShareScreen => "Share Screen",
            Self::InstallScreenPackages => "Install Packages",
            Self::StopScreen => "Stop Sharing Screen",
        }
    }

    pub fn warning(self) -> &'static str {
        match self {
            Self::SetUp => {
                "This sets up a Linux desktop for Codevisor. It may install Xfce and TigerVNC with administrator privileges."
            }
            Self::ReplaceOld => {
                "An older desktop runs as root. Everything open in it will close when you replace it."
            }
            Self::ReplaceUnmanaged => {
                "Codevisor didn’t set up this desktop. Replacing it starts a new desktop. The other one keeps running but is no longer shared."
            }
            Self::Remove => "This closes everything open in the desktop.",
            Self::Unshare => {
                "Codevisor will forget this desktop. The desktop itself keeps running."
            }
            Self::ShareScreen => {
                "Your signed-in Codevisor devices will be able to see and control the physical screen, including other windows and notifications."
            }
            Self::InstallScreenPackages => {
                "Codevisor will install packages for sharing this machine’s physical screen with administrator privileges."
            }
            Self::StopScreen => {
                "Codevisor devices will lose access to this machine’s physical screen."
            }
        }
    }

    pub fn destructive(self) -> bool {
        matches!(
            self,
            Self::ReplaceOld
                | Self::ReplaceUnmanaged
                | Self::Remove
                | Self::Unshare
                | Self::StopScreen
        )
    }
}

impl Desktop {
    pub fn busy(&self) -> bool {
        self.busy.is_some()
            || self
                .screen
                .as_ref()
                .is_some_and(|screen| screen.busy.is_some())
    }

    pub fn description(&self) -> &str {
        if let Some(busy) = self.busy.as_deref() {
            return busy;
        }
        match self.state {
            State::None => "No desktop on this machine yet.",
            State::Outdated => "This desktop was set up for an older version of Codevisor.",
            State::Running => "Desktop is running",
            State::Stopped => "The desktop isn’t running.",
        }
    }

    pub fn removal(&self) -> Option<Action> {
        if self.busy() || !matches!(self.state, State::Running | State::Stopped) {
            return None;
        }
        Some(if self.unmanaged {
            Action::Unshare
        } else {
            Action::Remove
        })
    }

    pub fn needs_admin(&self) -> bool {
        (!self.missing.is_empty() || self.old_desktop.is_some())
            && self.sudo.as_deref() != Some("passwordless")
    }

    fn permits(&self, action: Action) -> bool {
        if self.busy() {
            return false;
        }
        match action {
            Action::SetUp => true,
            Action::Remove | Action::Unshare => self.removal() == Some(action),
            Action::ReplaceOld | Action::ReplaceUnmanaged => {
                Attempt::default().next(self) == Next::Ask(action)
            }
            _ => self.screen.as_ref().and_then(Screen::action) == Some(action),
        }
    }
}

impl Screen {
    pub fn unavailable(&self) -> Option<&'static str> {
        if self.state != "none" {
            return None;
        }
        match self.session.as_deref() {
            None if !self.others.is_empty() => {
                Some("Another account is using this screen. Set up a separate desktop instead.")
            }
            Some("wayland") => Some(
                "This Wayland session can’t be shared. Use X11 or a supported wlroots session.",
            ),
            _ if !self.missing.is_empty() && self.sudo.as_deref() != Some("passwordless") => {
                Some("An administrator needs to install the missing packages.")
            }
            _ => None,
        }
    }

    pub fn action(&self) -> Option<Action> {
        if self.busy.is_some() || self.unavailable().is_some() {
            return None;
        }
        match self.state.as_str() {
            "running" | "waiting" | "stopped" => Some(Action::StopScreen),
            "none" if self.missing.is_empty() => Some(Action::ShareScreen),
            "none" => Some(Action::InstallScreenPackages),
            _ => None,
        }
    }

    pub fn description(&self) -> &str {
        self.busy.as_deref().unwrap_or(match self.state.as_str() {
            "running" => "Sharing the screen",
            "waiting" => "Waiting for a screen session",
            "stopped" => "Screen sharing stopped",
            "none" => "Off",
            _ => "Unavailable",
        })
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Attempt {
    requested_packages: bool,
    replaced_old: bool,
}

impl Attempt {
    fn next(self, status: &Desktop) -> Next {
        if status.busy.is_some() {
            return Next::Continue(Progress::Wait(self));
        }
        if self.requested_packages && status.failure.is_some() {
            return Next::Fail("Installing Xfce and TigerVNC failed.");
        }
        if status.unit_owned_by_another && status.state != State::Running {
            return Next::Fail(
                "Another Codevisor server manages this desktop. Check its setup there.",
            );
        }
        if self.replaced_old && status.old_desktop.is_some() {
            return Next::Fail("The older desktop is still running. Stop it, then try again.");
        }
        if status.needs_admin() {
            return Next::Fail("An administrator needs to run desktop setup on this machine.");
        }
        if status.old_desktop.is_some() {
            return Next::Ask(Action::ReplaceOld);
        }
        if !status.missing.is_empty() {
            if status.package_manager.is_none() {
                return Next::Fail("Install the missing packages on the machine, then try again.");
            }
            if self.requested_packages {
                return Next::Fail("Xfce and TigerVNC are still missing after the install.");
            }
            return Next::Continue(Progress::Install(self));
        }
        if status.state == State::Running && status.keeps_running {
            return Next::Ready;
        }
        if status.unmanaged {
            return Next::Ask(Action::ReplaceUnmanaged);
        }
        Next::Continue(Progress::Start)
    }
}

pub(crate) struct Outcome {
    pub status: Desktop,
    pub next: Next,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Next {
    Ready,
    Ask(Action),
    Fail(&'static str),
    Continue(Progress),
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Progress {
    Wait(Attempt),
    Install(Attempt),
    Start,
}

impl Outcome {
    fn observed(status: Desktop, attempt: Attempt) -> Self {
        let next = attempt.next(&status);
        Self { status, next }
    }

    fn finished(status: Desktop) -> Self {
        Self {
            status,
            next: Next::Ready,
        }
    }
}

const STATUS: &str = "/v1/desktop?screen=1";

impl Progress {
    pub fn label(&self) -> &'static str {
        match self {
            Self::Wait(_) => "Waiting for packages…",
            Self::Install(_) => "Installing desktop packages…",
            Self::Start => "Starting desktop…",
        }
    }

    pub async fn advance(self, client: &Client) -> Result<Outcome> {
        match self {
            Self::Wait(attempt) => {
                tokio::time::sleep(Duration::from_secs(2)).await;
                Ok(Outcome::observed(client.get(STATUS).await?, attempt))
            }
            Self::Install(mut attempt) => {
                attempt.requested_packages = true;
                let status = request(client, Method::POST, "/packages").await?;
                Ok(Outcome::observed(status, attempt))
            }
            Self::Start => request(client, Method::POST, "/start")
                .await
                .map(Outcome::finished),
        }
    }
}

pub(crate) async fn change(client: &Client, action: Action) -> Result<Outcome> {
    use Action::*;
    let status: Desktop = client.get(STATUS).await?;
    if !status.permits(action) {
        return Ok(Outcome {
            status,
            next: Next::Fail("The desktop changed. Review its current state before trying again."),
        });
    }
    let (method, suffix) = match action {
        SetUp => return Ok(Outcome::observed(status, Attempt::default())),
        ReplaceOld => {
            let status = request(client, Method::POST, "/replace-old").await?;
            return Ok(Outcome::observed(
                status,
                Attempt {
                    replaced_old: true,
                    ..Attempt::default()
                },
            ));
        }
        ReplaceUnmanaged => (Method::POST, "/start?replace=1"),
        Remove => (Method::DELETE, ""),
        Unshare => (Method::DELETE, "?unshare=1"),
        ShareScreen => (Method::POST, "/screen"),
        InstallScreenPackages => (Method::POST, "/screen/packages"),
        StopScreen => (Method::DELETE, "/screen"),
    };
    request(client, method, suffix).await.map(Outcome::finished)
}

async fn request(client: &Client, method: Method, suffix: &str) -> Result<Desktop> {
    let response = client
        .request(method, &format!("/v1/desktop{suffix}"))?
        .timeout(Duration::from_secs(150))
        .send()
        .await?;
    Ok(desktop_core::checked(response).await?.json().await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status() -> Desktop {
        serde_json::from_value(serde_json::json!({
            "state":"running","system":"Linux","account":"dev","missing":[],
            "sudo":"passwordless","packageManager":"apt","unmanaged":true
        }))
        .unwrap()
    }

    #[test]
    fn setup_requires_new_consent_for_each_existing_desktop() {
        let mut desktop = status();
        let attempt = Attempt::default();
        assert_eq!(desktop.removal(), Some(Action::Unshare));
        assert_eq!(attempt.next(&desktop), Next::Ask(Action::ReplaceUnmanaged));
        desktop.old_desktop = Some(OldDesktop {
            units: vec!["legacy".into()],
        });
        assert_eq!(attempt.next(&desktop), Next::Ask(Action::ReplaceOld));
        desktop.busy = Some("Installing".into());
        assert_eq!(desktop.removal(), None);
        assert_eq!(
            attempt.next(&desktop),
            Next::Continue(Progress::Wait(attempt))
        );
    }

    #[test]
    fn setup_waits_for_packages_without_reinstalling_or_escalating() {
        let mut desktop = status();
        desktop.unmanaged = false;
        desktop.missing.push("xfce".into());
        desktop.sudo = Some("password".into());
        let mut attempt = Attempt::default();
        assert!(matches!(attempt.next(&desktop), Next::Fail(_)));
        desktop.sudo = Some("passwordless".into());
        assert_eq!(
            attempt.next(&desktop),
            Next::Continue(Progress::Install(attempt))
        );
        attempt.requested_packages = true;
        desktop.busy = Some("Installing".into());
        assert_eq!(
            attempt.next(&desktop),
            Next::Continue(Progress::Wait(attempt))
        );
        desktop.busy = None;
        assert!(matches!(attempt.next(&desktop), Next::Fail(_)));
        desktop.missing.clear();
        assert_eq!(attempt.next(&desktop), Next::Continue(Progress::Start));
        desktop.keeps_running = true;
        assert_eq!(attempt.next(&desktop), Next::Ready);
    }

    #[test]
    fn setup_does_not_try_to_start_a_unit_owned_by_another_server() {
        let desktop: Desktop = serde_json::from_value(serde_json::json!({
            "state":"stopped","system":"Linux","account":"dev","missing":[],
            "unitOwnedByAnother":true
        }))
        .unwrap();
        assert!(matches!(Attempt::default().next(&desktop), Next::Fail(_)));
    }

    #[test]
    fn consent_to_unshare_never_authorizes_removing_a_new_managed_desktop() {
        let mut desktop = status();
        assert!(desktop.permits(Action::Unshare));
        assert!(!desktop.permits(Action::Remove));
        desktop.unmanaged = false;
        assert!(!desktop.permits(Action::Unshare));
        assert!(desktop.permits(Action::Remove));
        assert!(!desktop.permits(Action::ReplaceUnmanaged));
    }

    #[test]
    fn sharing_follows_the_active_session_and_preserves_a_way_to_stop() {
        for (patch, expected) in [
            (
                serde_json::json!({"session":"x11"}),
                Some(Action::ShareScreen),
            ),
            (
                serde_json::json!({"session":"wlroots","missing":["wayvnc"],"sudo":"passwordless"}),
                Some(Action::InstallScreenPackages),
            ),
            (serde_json::json!({"session":"wayland"}), None),
            (serde_json::json!({"others":["other"]}), None),
            (
                serde_json::json!({"missing":["x11vnc"],"sudo":"password"}),
                None,
            ),
            (
                serde_json::json!({"state":"waiting","others":["other"]}),
                Some(Action::StopScreen),
            ),
            (
                serde_json::json!({"state":"running","busy":"Installing"}),
                None,
            ),
        ] {
            let mut screen = serde_json::json!({"state":"none","missing":[],"others":[]});
            screen
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            let screen: Screen = serde_json::from_value(screen).unwrap();
            assert_eq!(screen.action(), expected, "{patch}");
        }
    }
}
