use super::{ReadySandbox, identity::unclaimed};
use crate::sandbox::{Sandbox, State};
use anyhow::{Result, ensure};
use std::time::Duration;
use tokio::time::Instant;

const SETUP_LIMIT: Duration = Duration::from_secs(30 * 60);
const REGISTRATION_LIMIT: Duration = Duration::from_secs(180);

pub(super) enum Workspace {
    Deferred,
    Starting {
        id: Option<String>,
        deadline: Instant,
    },
    Registering {
        id: Option<String>,
        deadline: Instant,
    },
    HandedOff(Option<String>),
    Claiming(String),
}

pub(super) enum Next {
    Wait,
    Stop(&'static str),
    Ready(ReadySandbox),
}

impl Workspace {
    pub fn begin(&mut self, workspace: Option<&str>, now: Instant) -> Result<()> {
        match self {
            Self::Deferred => {
                *self = Self::Starting {
                    id: workspace.map(str::to_owned),
                    deadline: now + SETUP_LIMIT,
                };
            }
            Self::HandedOff(None) => {
                *self = Self::HandedOff(workspace.map(str::to_owned));
            }
            _ => {
                ensure!(
                    self.id() == workspace,
                    "The sandbox belongs to another workspace."
                );
            }
        }
        Ok(())
    }

    pub fn next(&mut self, record: &Sandbox, now: Instant) -> Result<Next> {
        if let Some(workspace) = &record.workspace_id {
            ensure!(
                self.id() == Some(workspace.as_str()),
                "The sandbox belongs to another workspace."
            );
            ensure!(record.active(), "The claimed sandbox isn’t ready.");
        } else {
            ensure!(
                unclaimed(record),
                "The sandbox is no longer reserved for this chat."
            );
        }
        if matches!(self, Self::HandedOff(_)) {
            return ReadySandbox::verified(record).map(Next::Ready);
        }
        match record.state {
            State::Failed => return Ok(Next::Stop("The sandbox could not be set up.")),
            State::Destroying => return Ok(Next::Stop("The sandbox is being destroyed.")),
            State::Archived => return Ok(Next::Stop("The sandbox was archived.")),
            State::Creating | State::Bootstrapping | State::Syncing | State::Cloning => {
                let Self::Starting { deadline, .. } = self else {
                    return Ok(Next::Stop("The sandbox restarted."));
                };
                if record.state != State::Cloning && now >= *deadline {
                    return Ok(Next::Stop("The sandbox took too long to start."));
                }
                return Ok(Next::Wait);
            }
            State::Ready | State::Unknown => {}
        }

        let ready = ReadySandbox::verified(record)?;
        if let Self::Starting { id, .. } = self {
            *self = Self::Registering {
                id: id.clone(),
                deadline: now + REGISTRATION_LIMIT,
            };
        }
        if matches!(self, Self::Registering { deadline, .. } if now >= *deadline) {
            return Ok(Next::Stop("The sandbox didn’t connect to your account."));
        }
        Ok(Next::Ready(ready))
    }

    pub fn claiming(&self) -> bool {
        matches!(self, Self::Claiming(_) | Self::HandedOff(Some(_)))
    }

    pub fn needs_guest_check(&self) -> bool {
        matches!(
            self,
            Self::Registering { id: None, .. } | Self::HandedOff(_)
        )
    }

    fn id(&self) -> Option<&str> {
        match self {
            Self::Deferred => None,
            Self::Starting { id, .. } | Self::Registering { id, .. } | Self::HandedOff(id) => {
                id.as_deref()
            }
            Self::Claiming(id) => Some(id),
        }
    }
}
