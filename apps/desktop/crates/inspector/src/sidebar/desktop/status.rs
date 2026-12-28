use super::{DesktopAction, SHARING, Target};
use desktop_core::{Client, ServerError, navigation::Machine};
use serde::Deserialize;

const SHARE_CHECKS: u8 = 10;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) enum Phase {
    #[default]
    Checking,
    Unavailable,
    Failed,
    Installing,
    Missing,
    Outdated,
    Stopped,
    Administrator,
    ManagedElsewhere,
    Starting(u8),
    NotShared,
    Ready {
        options: bool,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Status {
    state: State,
    busy: Option<String>,
    #[serde(default)]
    unit_owned_by_another: bool,
    #[serde(default)]
    missing: Vec<String>,
    package_manager: Option<String>,
    sudo: Option<String>,
    old_desktop: Option<serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum State {
    None,
    Running,
    Stopped,
    Outdated,
}

pub(super) async fn check(client: &Client, target: &Target) -> anyhow::Result<Phase> {
    let machine: Machine = client.get("/v1/info").await?;
    if !target.matches(client, &machine) {
        return Ok(Phase::Unavailable);
    }
    let shared = machine.supports(SHARING);
    if machine.platform != "linux" || !machine.supports(super::SETUP) {
        return Ok(if shared {
            Phase::Ready { options: false }
        } else {
            Phase::Unavailable
        });
    }
    Ok(match client.get::<Status>("/v1/desktop").await {
        Ok(status) => status.phase(shared),
        Err(_) if shared => Phase::Ready { options: false },
        Err(error)
            if error
                .downcast_ref::<ServerError>()
                .is_some_and(|e| matches!(e.status.as_u16(), 404 | 501)) =>
        {
            Phase::Unavailable
        }
        Err(_) => Phase::Failed,
    })
}

impl Status {
    pub(super) fn phase(&self, shared: bool) -> Phase {
        if self.busy.is_some() {
            return Phase::Installing;
        }
        match self.state {
            State::Running if shared => Phase::Ready {
                options: !self.unit_owned_by_another,
            },
            State::Running => Phase::Starting(0),
            _ if self.unit_owned_by_another => Phase::ManagedElsewhere,
            _ if self.needs_administrator() => Phase::Administrator,
            State::None => Phase::Missing,
            State::Stopped => Phase::Stopped,
            State::Outdated => Phase::Outdated,
        }
    }

    fn needs_administrator(&self) -> bool {
        let needs_packages = !self.missing.is_empty() && self.package_manager.is_some();
        (needs_packages || self.old_desktop.is_some())
            && self.sudo.as_deref() != Some("passwordless")
    }
}

impl Phase {
    pub(super) fn permits(self, action: DesktopAction) -> bool {
        match action {
            DesktopAction::Open => matches!(self, Self::Ready { .. }),
            DesktopAction::Setup => matches!(
                self,
                Self::Missing
                    | Self::Stopped
                    | Self::Outdated
                    | Self::Administrator
                    | Self::Ready { options: true }
            ),
        }
    }

    pub(super) fn transition(self, next: Self) -> Self {
        match (self, next) {
            (Self::Starting(count), Self::Starting(_)) if count + 1 >= SHARE_CHECKS => {
                Self::NotShared
            }
            (Self::Starting(count), Self::Starting(_)) => Self::Starting(count + 1),
            (Self::NotShared, Self::Starting(_)) => Self::NotShared,
            _ => next,
        }
    }
}
