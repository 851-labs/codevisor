use super::{CloudSession, Presence, Sandbox, State, valid_id};
use crate::{
    reservation::Registration,
    sandbox::{Lifecycle, Power},
};
use anyhow::{Result, ensure};
use std::collections::HashSet;

#[derive(Clone)]
pub struct RunnerRecovery {
    pub sandbox: String,
    pub device: String,
    pub public_key: String,
    pub provider: String,
    pub project: String,
    pub workspace: String,
}

#[derive(Clone, Eq, PartialEq)]
pub struct RunnerTarget {
    pub device: String,
    pub public_key: String,
    created_at: String,
    account: Option<String>,
    profile: Option<String>,
    provider_account: Option<String>,
    source: String,
}

impl RunnerTarget {
    pub fn continues_wake(&self, original: &Self) -> bool {
        if self.device == original.device {
            return self == original;
        }
        self.account == original.account
            && self.profile == original.profile
            && self.provider_account == original.provider_account
            && self.source == original.source
    }
}

#[derive(Clone)]
pub struct PausedRunner {
    placement: PausedPlacement,
    wake_failure: Option<String>,
}

#[derive(Clone, Eq, PartialEq)]
struct PausedPlacement {
    target: RunnerTarget,
    provider_machine: Option<String>,
    replacing: bool,
}

impl PausedRunner {
    pub fn target(&self) -> &RunnerTarget {
        &self.placement.target
    }

    pub fn replacing(&self) -> bool {
        self.placement.replacing
    }

    pub fn same_placement(&self, other: &Self) -> bool {
        self.placement == other.placement
    }

    pub fn wake_failure(&self) -> Option<&str> {
        self.wake_failure.as_deref()
    }
}

pub enum RunnerLocation {
    Waiting,
    Removed,
    Paused(Box<PausedRunner>),
    Ready(RunnerTarget),
}

impl RunnerRecovery {
    pub fn may_resume(
        &self,
        candidate: &RunnerTarget,
        reviewed: Option<&RunnerTarget>,
    ) -> Result<bool> {
        if let Some(expected) = reviewed {
            ensure!(
                candidate == expected,
                "The sandbox changed during recovery."
            );
            return Ok(true);
        }
        if candidate.device != self.device {
            return Ok(false);
        }
        ensure!(
            candidate.public_key == self.public_key,
            "The machine key changed."
        );
        Ok(true)
    }

    pub async fn locate(&self, cloud: &CloudSession) -> Result<RunnerLocation> {
        let records = cloud.sandboxes().await?;
        let Some(record) = self.placement(&records) else {
            return Ok(RunnerLocation::Removed);
        };
        if record.power != Some(Power::Paused)
            && (!record.active() || record.device_id.is_none() || record.replacing_device.is_some())
        {
            return Ok(RunnerLocation::Waiting);
        }
        let (presence, consent) = tokio::try_join!(cloud.machines(), cloud.consent(None))?;
        ensure!(consent.agreed, "Enable Sandboxes in Settings.");
        self.target(record, &presence)
    }

    pub async fn prepare_wake(
        self,
        cloud: CloudSession,
        expected: &PausedRunner,
    ) -> Result<Option<RunnerWake>> {
        match self.locate(&cloud).await? {
            RunnerLocation::Paused(next) if next.same_placement(expected) => {
                Ok(Some(RunnerWake { route: self, cloud }))
            }
            RunnerLocation::Waiting | RunnerLocation::Ready(_) => Ok(None),
            _ => anyhow::bail!("The sandbox changed before it could wake."),
        }
    }

    fn wakeable(&self, row: &Sandbox) -> bool {
        row.device_id.as_ref() == Some(&self.device)
            && !row.created_at.is_empty()
            && valid_id(&row.project_id)
            && row.actions().contains(&Lifecycle::Wake)
            && match row.replacing_device.as_ref() {
                None => row
                    .provider_machine_id
                    .as_ref()
                    .is_some_and(|id| !id.trim().is_empty()),
                Some(device) => {
                    device == &self.device
                        && row.cloud_recovery
                        && row.profile_id.as_deref().is_some_and(valid_id)
                }
            }
    }

    fn placement<'a>(&self, records: &'a [Sandbox]) -> Option<&'a Sandbox> {
        let record = records.iter().find(|r| r.id == self.sandbox)?;
        if !valid_id(&self.device)
            || self.public_key.is_empty()
            || !valid_id(&self.workspace)
            || !record.is_cloud_runner()
            || record.provider != self.provider
            || record.workspace_id.as_ref() != Some(&self.workspace)
            || record.guest_project_id() != Some(&self.project)
            || record.agent.is_some()
            || record.agent_id.is_some()
            || record.archived_at.is_some()
            || record.destroying_for_archive
            || record.placeholder_pending
            || !matches!(
                record.state,
                State::Creating
                    | State::Bootstrapping
                    | State::Syncing
                    | State::Cloning
                    | State::Ready
            )
            || !(matches!(record.power, None | Some(Power::Waking))
                || record.power == Some(Power::Paused) && self.wakeable(record))
            || records
                .iter()
                .filter(|other| {
                    other.id == record.id
                        || (other.state != State::Archived
                            && (other.workspace_id == record.workspace_id
                                || other.device_id.is_some()
                                    && other.device_id == record.device_id))
                })
                .nth(1)
                .is_some()
        {
            return None;
        }
        Some(record)
    }

    fn target(&self, record: &Sandbox, presence: &Presence) -> Result<RunnerLocation> {
        let Some(id) = record.device_id.as_ref().filter(|id| valid_id(id)) else {
            return Ok(RunnerLocation::Removed);
        };
        let mut previous = HashSet::new();
        if !record
            .previous_device_ids
            .iter()
            .all(|old| old != id && valid_id(old) && previous.insert(old))
            || (id != &self.device && !previous.contains(&self.device))
            || presence
                .machines
                .iter()
                .any(|row| row.device_id != *id && row.server_id.as_ref() == Some(id))
        {
            return Ok(RunnerLocation::Removed);
        }
        if id != &self.device
            && presence
                .machines
                .iter()
                .any(|row| row.device_id == self.device)
        {
            return Ok(RunnerLocation::Waiting);
        }
        let registered = Registration::in_cloud(record, presence, "codevisor-cloud")?;
        let paused = record.power == Some(Power::Paused);
        if registered == Registration::Missing || !paused && registered != Registration::Online {
            return Ok(RunnerLocation::Waiting);
        }
        let Some(key) = presence
            .machines
            .iter()
            .find(|row| row.device_id == *id)
            .and_then(|row| row.public_key.as_ref())
            .filter(|key| !key.trim().is_empty())
        else {
            return Ok(RunnerLocation::Waiting);
        };
        if id == &self.device && *key != self.public_key || paused && !self.wakeable(record) {
            return Ok(RunnerLocation::Removed);
        }
        let target = RunnerTarget {
            device: id.clone(),
            public_key: key.clone(),
            created_at: record.created_at.clone(),
            account: record
                .runner
                .as_ref()
                .and_then(|runner| runner.account_id.clone()),
            profile: record.profile_id.clone(),
            provider_account: record.account_id.clone(),
            source: record.project_id.clone(),
        };
        if paused {
            return Ok(RunnerLocation::Paused(Box::new(PausedRunner {
                placement: PausedPlacement {
                    target,
                    provider_machine: record.provider_machine_id.clone(),
                    replacing: record.replacing_device.is_some(),
                },
                wake_failure: record.wake_failure(),
            })));
        }
        Ok(RunnerLocation::Ready(target))
    }
}

pub struct RunnerWake {
    route: RunnerRecovery,
    cloud: CloudSession,
}

impl RunnerWake {
    pub async fn start(self) -> Result<()> {
        let row = self.cloud.wake_sandbox(&self.route.sandbox).await?;
        ensure!(
            self.route.placement(&[row]).is_some(),
            "Couldn’t verify the sandbox wake request."
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests;
