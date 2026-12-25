mod recovery;
pub use recovery::{PausedRunner, RunnerLocation, RunnerRecovery, RunnerTarget};

use crate::{
    CloudSession,
    api::{Api, Data, optional, path_id},
    catalog::cloud_hosted,
    cloud::{Device, Presence},
    machine::ServerInfo,
    reservation::{self, unclaimed},
    sandbox::{Sandbox, State, valid_id},
    sandbox_api::Source,
};
use anyhow::{Result, ensure};
use desktop_core::Client;
use serde_json::json;

impl CloudSession {
    pub async fn runner_workspace(
        &self,
        client: &Client,
        sandbox_id: &str,
        project_id: &str,
    ) -> Result<Option<String>> {
        self.resolve_runner_workspace(client, sandbox_id, project_id, None)
            .await
            .map_err(reservation::public_error)
    }

    pub async fn claim_runner_workspace(
        &self,
        client: &Client,
        sandbox_id: &str,
        project_id: &str,
        workspace_id: &str,
    ) -> Result<()> {
        let workspace = reservation::workspace_id(workspace_id)?;
        let confirmed = self
            .resolve_runner_workspace(client, sandbox_id, project_id, Some(&workspace))
            .await
            .map_err(reservation::public_error)?;
        ensure!(
            confirmed.as_ref() == Some(&workspace),
            "The sandbox belongs to another workspace."
        );
        Ok(())
    }

    async fn resolve_runner_workspace(
        &self,
        client: &Client,
        sandbox_id: &str,
        project_id: &str,
        claim: Option<&str>,
    ) -> Result<Option<String>> {
        ensure!(
            client.runner_sandbox_id() == Some(sandbox_id)
                && valid_id(sandbox_id)
                && valid_id(project_id),
            "Invalid runner destination."
        );
        let mut api = Api::new(client.clone());
        api.cloud = Some(self.clone());
        let ((info, presence), record, consent) = tokio::try_join!(
            api.cloud_identity(),
            Source::Cloud.sandbox(&api, sandbox_id),
            self.consent(None),
        )?;
        ensure!(consent.agreed, "Enable Sandboxes in Settings.");
        record.verify_runner(&info, &presence, project_id)?;
        let Some(workspace) = claim else {
            return Ok(record.workspace_id);
        };
        if !record.needs_runner_claim(workspace)? {
            return Ok(record.workspace_id);
        }
        let path = format!("sandboxes/{}/workspace", path_id(sandbox_id)?);
        let claimed = Source::Cloud
            .post(&api, &path, &json!({"workspaceId":workspace}))
            .await?;
        claimed.verify_runner(&info, &presence, project_id)?;
        ensure!(
            record.created_at == claimed.created_at && record.project_id == claimed.project_id,
            "The sandbox changed while linking the workspace."
        );
        Ok(claimed.workspace_id)
    }
}

impl Api {
    pub(super) async fn load_runners(&self, data: &mut Data) {
        let Some(cloud) = self.cloud.as_ref().filter(|_| data.cloud_connected()) else {
            return;
        };
        if !data.presence.machines.iter().any(Device::cloud_sandbox) {
            return;
        }
        let (records, consent) = tokio::join!(Source::Cloud.list(self), cloud.consent(None));
        data.consent = optional(consent, "sandbox consent", &mut data.warnings);
        if let Some(records) = optional(records, "Cloud sandboxes", &mut data.warnings) {
            data.set_runners(records);
        }
    }
}

impl Data {
    pub(super) fn runner_access(&self) -> bool {
        self.cloud_connected() && self.consent.as_ref().is_some_and(|consent| consent.agreed)
    }

    pub(super) fn set_runners(&mut self, mut records: Vec<Sandbox>) {
        let Some(info) = self.info.as_ref().filter(|_| self.runner_access()) else {
            self.sandboxes.clear();
            return;
        };
        records.retain(|sandbox| {
            sandbox.state != State::Archived
                && sandbox.runner_registration(info, &self.presence).is_some()
        });
        self.sandboxes = records;
    }
}

impl Sandbox {
    pub(super) fn is_cloud_runner(&self) -> bool {
        self.runner.is_some()
            && self.source == Source::Cloud
            && valid_id(&self.id)
            && cloud_hosted(&self.provider)
            && self.created_on.as_deref() == Some("codevisor-cloud")
            && self.platform.as_deref().is_none_or(|os| os == "linux")
    }

    pub(super) fn needs_runner_claim(&self, workspace: &str) -> Result<bool> {
        if let Some(assigned) = &self.workspace_id {
            ensure!(
                assigned == workspace,
                "The sandbox belongs to another workspace."
            );
            return Ok(false);
        }
        ensure!(
            unclaimed(self),
            "The sandbox is no longer available for a new workspace."
        );
        Ok(true)
    }

    pub(super) fn verify_runner(
        &self,
        info: &ServerInfo,
        presence: &Presence,
        project_id: &str,
    ) -> Result<()> {
        ensure!(
            info.runner_sandbox.as_ref() == Some(&self.id)
                && self.runner.is_some()
                && self.guest_project_id() == Some(project_id)
                && self.workspace_id.as_deref().is_none_or(valid_id)
                && self.verified_device(info, presence).is_some(),
            "The connected runner doesn’t match this sandbox and project."
        );
        Ok(())
    }

    pub(super) fn runner_registration<'a>(
        &self,
        info: &ServerInfo,
        presence: &'a Presence,
    ) -> Option<&'a Device> {
        let id = self.device_id.as_deref().filter(|id| valid_id(id))?;
        if !self.is_cloud_runner() {
            return None;
        }
        let current = info.cloud_device_id.as_deref() == Some(id);
        if current != (info.runner_sandbox.as_ref() == Some(&self.id)) {
            return None;
        }
        presence.machines.iter().find(|device| {
            device.device_id == id
                && device.cloud_sandbox()
                && device
                    .ephemeral
                    .as_ref()
                    .is_some_and(|origin| origin.provider == self.provider)
                && self
                    .machine_id
                    .as_deref()
                    .is_none_or(|mid| device.identifies(mid))
        })
    }
}
