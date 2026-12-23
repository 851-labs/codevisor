//! Desktop setup targets the connected Linux server. A roster entry alone never
//! authorizes sending a desktop change to the currently selected server.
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
    pub busy: Option<String>,
    pub failure: Option<String>,
    pub problem: Option<String>,
    pub missing: Vec<String>,
    pub package_manager: Option<String>,
    pub sudo: Option<String>,
    pub old_desktop: Option<OldDesktop>,
    pub setup_command: Option<String>,
    pub start_at_boot_hint: Option<String>,
    pub screen: Option<Screen>,
    #[serde(default)]
    pub unmanaged: bool,
    #[serde(default)]
    pub keeps_running: bool,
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
}

#[derive(Default)]
struct Attempt {
    requested_packages: bool,
    replaced_old: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum Step {
    Wait,
    Ask(Action),
    Fail(&'static str),
    Install,
    Start,
    Done,
}

impl Attempt {
    fn next(&self, status: &Desktop) -> Step {
        if status.busy.is_some() {
            return Step::Wait;
        }
        if self.requested_packages && status.failure.is_some() {
            return Step::Fail("Installing Xfce and TigerVNC failed.");
        }
        if self.replaced_old && status.old_desktop.is_some() {
            return Step::Fail("The older desktop is still running. Stop it, then try again.");
        }
        if status.needs_admin() {
            return Step::Fail("An administrator needs to run desktop setup on this machine.");
        }
        if status.old_desktop.is_some() {
            return Step::Ask(Action::ReplaceOld);
        }
        if !status.missing.is_empty() {
            if status.package_manager.is_none() {
                return Step::Fail("Install the missing packages on the machine, then try again.");
            }
            if self.requested_packages {
                return Step::Fail("Xfce and TigerVNC are still missing after the install.");
            }
            return Step::Install;
        }
        if status.state == State::Running && status.keeps_running {
            return Step::Done;
        }
        if status.unmanaged {
            return Step::Ask(Action::ReplaceUnmanaged);
        }
        Step::Start
    }
}

pub(crate) struct Outcome {
    pub status: Desktop,
    pub ask: Option<Action>,
    pub failure: Option<&'static str>,
}

impl Outcome {
    fn finished(status: Desktop) -> Self {
        Self {
            status,
            ask: None,
            failure: None,
        }
    }
}

pub(crate) async fn change(client: &Client, action: Action) -> Result<Outcome> {
    use Action::*;
    let mut attempt = Attempt::default();
    let mut status = match action {
        SetUp => client.get("/v1/desktop").await?,
        ReplaceOld => {
            attempt.replaced_old = true;
            request(client, Method::POST, "/replace-old").await?
        }
        other => {
            let (method, suffix) = match other {
                ReplaceUnmanaged => (Method::POST, "/start?replace=1"),
                Remove => (Method::DELETE, ""),
                Unshare => (Method::DELETE, "?unshare=1"),
                ShareScreen => (Method::POST, "/screen"),
                InstallScreenPackages => (Method::POST, "/screen/packages"),
                StopScreen => (Method::DELETE, "/screen"),
                SetUp | ReplaceOld => unreachable!(),
            };
            return request(client, method, suffix).await.map(Outcome::finished);
        }
    };
    loop {
        status = match attempt.next(&status) {
            Step::Done => return Ok(Outcome::finished(status)),
            Step::Ask(next) => {
                return Ok(Outcome {
                    ask: Some(next),
                    ..Outcome::finished(status)
                });
            }
            Step::Fail(message) => {
                return Ok(Outcome {
                    failure: Some(message),
                    ..Outcome::finished(status)
                });
            }
            Step::Wait => {
                tokio::time::sleep(Duration::from_secs(2)).await;
                client.get("/v1/desktop").await?
            }
            Step::Install => {
                attempt.requested_packages = true;
                request(client, Method::POST, "/packages").await?
            }
            Step::Start => {
                return request(client, Method::POST, "/start")
                    .await
                    .map(Outcome::finished);
            }
        };
    }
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
        assert_eq!(attempt.next(&desktop), Step::Ask(Action::ReplaceUnmanaged));
        desktop.old_desktop = Some(OldDesktop {
            units: vec!["legacy".into()],
        });
        assert_eq!(attempt.next(&desktop), Step::Ask(Action::ReplaceOld));
        desktop.busy = Some("Installing".into());
        assert_eq!(desktop.removal(), None);
        assert_eq!(attempt.next(&desktop), Step::Wait);
    }

    #[test]
    fn setup_waits_for_packages_without_reinstalling_or_escalating() {
        let mut desktop = status();
        desktop.unmanaged = false;
        desktop.missing.push("xfce".into());
        desktop.sudo = Some("password".into());
        let mut attempt = Attempt::default();
        assert!(matches!(attempt.next(&desktop), Step::Fail(_)));
        desktop.sudo = Some("passwordless".into());
        assert_eq!(attempt.next(&desktop), Step::Install);
        attempt.requested_packages = true;
        desktop.busy = Some("Installing".into());
        assert_eq!(attempt.next(&desktop), Step::Wait);
        desktop.busy = None;
        assert!(matches!(attempt.next(&desktop), Step::Fail(_)));
        desktop.missing.clear();
        assert_eq!(attempt.next(&desktop), Step::Start);
        desktop.keeps_running = true;
        assert_eq!(attempt.next(&desktop), Step::Done);
    }
}
