use super::{CloudSession, Presence, Sandbox, State, valid_id};
use crate::{reservation::Registration, sandbox::Power};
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
}

pub enum RunnerLocation {
    Waiting,
    Removed,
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
        if !record.active() || record.device_id.is_none() || record.replacing_device.is_some() {
            return Ok(RunnerLocation::Waiting);
        }
        let (presence, consent) = tokio::try_join!(cloud.machines(), cloud.consent(None))?;
        ensure!(consent.agreed, "Enable Sandboxes in Settings.");
        self.target(record, &presence)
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
            || !matches!(
                record.state,
                State::Creating
                    | State::Bootstrapping
                    | State::Syncing
                    | State::Cloning
                    | State::Ready
            )
            || !matches!(record.power, None | Some(Power::Waking))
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
        if registered != Registration::Online {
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
        if id == &self.device && *key != self.public_key {
            return Ok(RunnerLocation::Removed);
        }
        Ok(RunnerLocation::Ready(RunnerTarget {
            device: id.clone(),
            public_key: key.clone(),
            created_at: record.created_at.clone(),
            account: record
                .runner
                .as_ref()
                .and_then(|runner| runner.account_id.clone()),
        }))
    }
}

#[cfg(test)]
mod tests;
