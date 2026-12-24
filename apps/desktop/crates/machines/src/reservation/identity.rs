use super::{ProjectSource, ReadySandbox, SandboxRequest};
use crate::{
    SandboxProfile,
    sandbox::{Sandbox, State},
    sandbox_api::Source,
};
use anyhow::{Context, Result, ensure};

pub(super) struct Confirmed {
    record: Box<Sandbox>,
    ownership: Ownership,
}

enum Ownership {
    Created(ProjectSource),
    Restored,
}

impl ProjectSource {
    fn verify(&self, record: &Sandbox) -> Result<()> {
        if let Self::Bot(name) = self {
            ensure!(
                record.project_name.as_ref() == Some(name) && record.repo_url.is_none(),
                "The sandbox doesn’t match the new bot project."
            );
        }
        Ok(())
    }
}

pub(super) struct Removal<'a>(&'a Confirmed);

impl Removal<'_> {
    pub fn record(&self) -> &Sandbox {
        self.0.record()
    }

    pub fn verify(&self, latest: &Sandbox) -> Result<bool> {
        self.0.verify_next(latest)?;
        if !removable(latest) {
            return Ok(false);
        }
        let checked = self.record();
        ensure!(
            checked.device_id == latest.device_id && checked.machine_id == latest.machine_id,
            "The sandbox device changed during cleanup."
        );
        Ok(true)
    }
}

impl Confirmed {
    fn verify(
        record: &Sandbox,
        request: &SandboxRequest,
        profile: &SandboxProfile,
        source: Source,
        owner: &str,
    ) -> Result<()> {
        ensure!(
            record.id == request.sandbox_id
                && record.source == source
                && profile.id == request.profile_id
                && record.profile_id.as_ref() == Some(&request.profile_id)
                && record.project_id.eq_ignore_ascii_case(&request.project_id)
                && record.provider == profile.provider
                && record.account_id == profile.account_id
                && record
                    .profile_name
                    .as_ref()
                    .is_none_or(|name| name == &profile.name)
                && record.created_on.as_deref() == Some(owner)
                && record.release_channel.as_ref() == Some(&request.release_channel)
                && !record.created_at.trim().is_empty(),
            "The sandbox doesn't match this chat."
        );
        Ok(())
    }

    pub fn created(
        record: Sandbox,
        request: &SandboxRequest,
        profile: &SandboxProfile,
        source: Source,
        owner: &str,
        project: ProjectSource,
    ) -> Result<Self> {
        Self::verify(&record, request, profile, source, owner)?;
        project.verify(&record)?;
        ensure!(
            record.state == State::Creating
                && record.power.is_none()
                && record.provider_machine_id.is_none()
                && record.machine_id.is_none()
                && record.device_id.is_none()
                && record.remote_project_id.is_none()
                && unclaimed(&record),
            "Couldn’t confirm creation of the requested sandbox."
        );
        Ok(Self {
            record: Box::new(record),
            ownership: Ownership::Created(project),
        })
    }

    pub fn restored(
        record: Sandbox,
        request: &SandboxRequest,
        profile: &SandboxProfile,
        source: Source,
        owner: &str,
        workspace: &str,
    ) -> Result<Self> {
        Self::verify(&record, request, profile, source, owner)?;
        if let Some(assigned) = &record.workspace_id {
            ensure!(
                assigned == workspace,
                "The sandbox belongs to another workspace."
            );
        } else {
            ensure!(
                unclaimed(&record),
                "The sandbox isn't reserved for this chat."
            );
        }
        if record.active() {
            ReadySandbox::verified(&record)?;
        } else {
            ensure!(
                record.setting_up() && record.power.is_none() && record.workspace_id.is_none(),
                "This sandbox is no longer available."
            );
        }
        Ok(Self {
            record: Box::new(record),
            ownership: Ownership::Restored,
        })
    }

    pub fn created_here(&self) -> bool {
        matches!(self.ownership, Ownership::Created(_))
    }

    pub fn verify_handoff(&self) -> Result<()> {
        ensure!(
            self.created_here() && self.record.machine_id.is_some(),
            "Couldn’t verify the new sandbox machine."
        );
        if matches!(self.ownership, Ownership::Created(ProjectSource::Bot(_))) {
            ensure!(
                self.record.runner.is_none(),
                "This sandbox runs a standalone chat runner and can’t host bots."
            );
        }
        Ok(())
    }

    pub fn record(&self) -> &Sandbox {
        &self.record
    }

    pub fn removal_candidate(&self) -> Option<Removal<'_>> {
        (self.created_here() && removable(self.record())).then_some(Removal(self))
    }

    pub fn observe(&mut self, next: Sandbox) -> Result<&Sandbox> {
        self.verify_next(&next)?;
        *self.record = next;
        Ok(self.record())
    }

    fn verify_next(&self, next: &Sandbox) -> Result<()> {
        if let Ownership::Created(project) = &self.ownership {
            project.verify(next)?;
        }
        let prior = self.record();
        ensure!(
            next.id == prior.id
                && next.source == prior.source
                && next.created_at == prior.created_at
                && next.created_on == prior.created_on
                && next.profile_id == prior.profile_id
                && next.provider == prior.provider
                && next.account_id == prior.account_id
                && next.release_channel == prior.release_channel
                && next.project_id.eq_ignore_ascii_case(&prior.project_id)
                && next.repo_url == prior.repo_url
                && unchanged(&prior.provider_machine_id, &next.provider_machine_id)
                && unchanged(&prior.device_id, &next.device_id)
                && unchanged(&prior.machine_id, &next.machine_id)
                && unchanged(&prior.remote_project_id, &next.remote_project_id)
                && unchanged(&prior.workspace_id, &next.workspace_id),
            "The sandbox identity changed."
        );
        Ok(())
    }
}

pub(super) fn unclaimed(record: &Sandbox) -> bool {
    record.defers_workspace
        && record.workspace_id.is_none()
        && record.workspace_name.is_none()
        && record.workspace_opened_at.is_none()
        && record.archived_at.is_none()
        && record.agent.is_none()
        && record.agent_id.is_none()
        && !record.restores_workspace
        && !record.placeholder_pending
        && !record.kept_in_cloud
        && !record.has_saved_work
        && !record.has_saved_chats
}

fn removable(record: &Sandbox) -> bool {
    unclaimed(record)
        && record.power.is_none()
        && (record.setting_up() || matches!(record.state, State::Failed | State::Ready))
}

impl Sandbox {
    pub(super) fn guest_id(&self) -> Result<&str> {
        let device_id = self
            .device_id
            .as_deref()
            .filter(|id| valid_id(id))
            .context("The sandbox didn’t report its device.")?;
        ensure!(
            self.machine_id
                .as_deref()
                .is_none_or(|id| !id.trim().is_empty()
                    && id
                        .strip_prefix("cloud:")
                        .is_none_or(|alias| alias == device_id)),
            "The sandbox device changed."
        );
        Ok(device_id)
    }
}

impl ReadySandbox {
    pub(super) fn verified(record: &Sandbox) -> Result<Self> {
        ensure!(
            record.active()
                && record.defers_workspace
                && record.agent.is_none()
                && record.agent_id.is_none()
                && !record.restores_workspace,
            "The sandbox isn’t ready for this chat."
        );
        let device_id = record.guest_id()?;
        let remote_project_id = record
            .remote_project_id
            .as_deref()
            .filter(|id| valid_id(id))
            .context("The sandbox didn’t report its project.")?;
        Ok(Self {
            sandbox_id: record.id.clone(),
            device_id: device_id.to_owned(),
            remote_project_id: remote_project_id.to_owned(),
        })
    }
}

pub(super) fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..")
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn unchanged(previous: &Option<String>, current: &Option<String>) -> bool {
    previous.is_none() || previous == current
}
