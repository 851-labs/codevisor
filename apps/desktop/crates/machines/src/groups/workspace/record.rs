use super::{CHANGED, Owner, SandboxPower, WorkspaceGuest, WorkspaceSandbox, only};
use crate::{
    groups::records::{guest_record, owned_by},
    sandbox::{Lifecycle, Power, Sandbox, State, valid_id},
};
use anyhow::{Context, Result, ensure};
use std::sync::Arc;

#[derive(Clone, Eq, PartialEq)]
pub(super) struct Binding {
    pub(super) id: String,
    pub(super) workspace: String,
    profile: String,
    created: String,
    project: String,
    account: Option<String>,
}

impl Binding {
    fn resolve(
        guest: &WorkspaceGuest,
        owner: &Owner,
        rows: &[Sandbox],
    ) -> Option<(Self, SandboxPower, Option<String>)> {
        let row = guest_record(rows, &guest.device, &guest.server)?;
        let profile = row.profile_id.as_deref().filter(|id| valid_id(id))?;
        let workspace = row.workspace_id.as_deref().filter(|id| valid_id(id))?;
        if !owned_by(row, owner.server.as_ref())
            || guest.owner_device
                != owner
                    .server
                    .as_ref()
                    .map_or(super::CLOUD, |s| s.device.as_str())
            || row.provider != guest.provider
            || row.runner.is_some()
            || guest.checkout.as_deref().is_some_and(|project| {
                !valid_id(project) || row.guest_project_id() != Some(project)
            })
            || row.agent.is_some()
            || row.agent_id.is_some()
            || row.placeholder_pending
            || row.state != State::Ready
            || row.created_at.is_empty()
            || !valid_id(&row.project_id)
            || row.account_id.as_deref().is_some_and(|id| !valid_id(id))
            || only(
                guest
                    .workspaces
                    .iter()
                    .filter(|id| id.eq_ignore_ascii_case(workspace)),
            )? != workspace
            || only(rows.iter().filter(|s| {
                s.workspace_id
                    .as_deref()
                    .is_some_and(|id| id.eq_ignore_ascii_case(workspace))
            }))?
            .id != row.id
        {
            return None;
        }
        let power = match row.power {
            None if row.active() => SandboxPower::Ready,
            Some(Power::Paused) if row.actions().contains(&Lifecycle::Wake) => SandboxPower::Paused,
            Some(Power::Waking) => SandboxPower::Waking,
            _ => return None,
        };
        Some((
            Self {
                id: row.id.clone(),
                workspace: workspace.into(),
                profile: profile.into(),
                created: row.created_at.clone(),
                project: row.project_id.clone(),
                account: row.account_id.clone(),
            },
            power,
            row.wake_failure(),
        ))
    }
}

impl WorkspaceSandbox {
    pub fn hosts_chat(&self, sandbox: &str, workspace: &str, project: &str) -> bool {
        self.id() == sandbox
            && self.workspace() == workspace
            && valid_id(project)
            && self.guest.checkout.as_deref() == Some(project)
    }

    pub(super) fn resolve(
        guest: WorkspaceGuest,
        owner: Arc<Owner>,
        rows: &[Sandbox],
    ) -> Option<Self> {
        let (binding, power, wake_failure) = Binding::resolve(&guest, &owner, rows)?;
        Some(Self {
            guest,
            owner,
            binding,
            power,
            wake_failure,
        })
    }

    pub(super) fn check(&self, rows: &[Sandbox]) -> Result<SandboxPower> {
        let (current, power, _) =
            Binding::resolve(&self.guest, &self.owner, rows).context(CHANGED)?;
        ensure!(current == self.binding, CHANGED);
        Ok(power)
    }
}
