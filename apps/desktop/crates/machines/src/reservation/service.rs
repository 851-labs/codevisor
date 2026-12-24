use super::{
    Creation, ProjectSource, SandboxRequest,
    identity::{Confirmed, Removal},
    missing,
    registration::Registration,
};
use crate::{
    api::{Api, path_id},
    catalog::Catalog,
    chat::{Creator, Host},
    cloud::Presence,
    sandbox::{Launch, Project, Sandbox},
    sandbox_api::Source,
};
use anyhow::{Context, Result, anyhow, ensure};
use reqwest::Method;
use serde::Serialize;
use serde_json::json;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

pub(super) trait Service {
    fn start(
        &self,
        request: SandboxRequest,
        project: ProjectSource,
        cancelling: Arc<AtomicBool>,
    ) -> Creation;
    async fn resume(&self, request: &SandboxRequest, workspace: &str) -> Result<Confirmed>;
    async fn read(&self, id: &str) -> Result<Sandbox>;
    async fn registered(&self, record: &Sandbox) -> Result<bool>;
    async fn choose(&self, id: &str, harness: &str) -> Result<Sandbox>;
    async fn claim(&self, id: &str, workspace: &str) -> Result<Sandbox>;
    async fn destroy(&self, removal: Removal<'_>) -> Result<()>;
}

impl Service for Creator {
    fn start(
        &self,
        request: SandboxRequest,
        project: ProjectSource,
        cancelling: Arc<AtomicBool>,
    ) -> Creation {
        let creator = self.clone();
        desktop_core::spawn(async move { creator.create(&request, project, &cancelling).await })
    }

    async fn resume(&self, request: &SandboxRequest, workspace: &str) -> Result<Confirmed> {
        let api = self.api();
        let ((body, catalog), record) =
            tokio::try_join!(self.resolve(request, &api), self.read(&request.sandbox_id),)?;
        self.profile.verify_target(&catalog)?;
        body.verify_source(&record)?;
        let proof = Confirmed::restored(
            record,
            request,
            &self.profile,
            self.source,
            self.owner(),
            workspace,
        )?;
        let presence = self.verify_context().await?;
        let guest = proof.record();
        if guest.device_id.is_some() || guest.machine_id.is_some() {
            let registered = self.registration(guest, presence.as_ref()).await?;
            ensure!(
                registered != Registration::Missing || guest.setting_up(),
                "Couldn’t verify the saved sandbox device."
            );
        }
        Ok(proof)
    }

    async fn read(&self, id: &str) -> Result<Sandbox> {
        self.source.sandbox(&self.api(), id).await
    }

    async fn registered(&self, record: &Sandbox) -> Result<bool> {
        let presence = if record.is_cloud_runner() {
            ensure!(
                self.source == Source::Cloud && self.profile.runs_in_cloud,
                "The sandbox host changed."
            );
            let cloud = self.cloud.as_ref().context("Sign in to Codevisor Cloud.")?;
            let (presence, consent) = tokio::try_join!(self.verify_context(), cloud.consent(None))?;
            ensure!(consent.agreed, "Enable Sandboxes in Settings.");
            presence
        } else {
            self.verify_account().await?
        };
        Ok(self.registration(record, presence.as_ref()).await? == Registration::Online)
    }

    async fn choose(&self, id: &str, harness: &str) -> Result<Sandbox> {
        self.verify_account().await?;
        let path = format!("sandboxes/{}/harness", path_id(id)?);
        self.source
            .write(
                &self.api(),
                Method::PUT,
                &path,
                &json!({"harnessId":harness}),
            )
            .await
    }

    async fn claim(&self, id: &str, workspace: &str) -> Result<Sandbox> {
        let path = format!("sandboxes/{}/workspace", path_id(id)?);
        self.source
            .post(&self.api(), &path, &json!({"workspaceId":workspace}))
            .await
    }

    async fn destroy(&self, removal: Removal<'_>) -> Result<()> {
        let record = removal.record();
        let presence = self.verify_account().await?;
        if record.device_id.is_some() || record.machine_id.is_some() {
            ensure!(
                self.registration(record, presence.as_ref()).await? != Registration::Missing,
                "Couldn’t verify the sandbox device for cleanup."
            );
        }
        let latest = match self.read(&record.id).await {
            Ok(latest) => latest,
            Err(error) if missing(&error) => return Ok(()),
            Err(error) => return Err(error),
        };
        if !removal.verify(&latest)? {
            return Ok(());
        }
        let path = format!("sandboxes/{}", path_id(&record.id)?);
        match self.source.delete(&self.api(), &path).await {
            Err(error) if missing(&error) => Ok(()),
            result => result,
        }
    }
}

impl Creator {
    fn api(&self) -> Api {
        let mut api = Api::new(self.host.client.clone());
        api.cloud.clone_from(&self.cloud);
        api
    }

    fn owner(&self) -> &str {
        if self.profile.runs_in_cloud {
            "codevisor-cloud"
        } else {
            &self.host.info.id
        }
    }

    async fn resolve<'a>(
        &self,
        request: &'a SandboxRequest,
        api: &Api,
    ) -> Result<(Deferred<'a>, Catalog)> {
        let composer = Api::new(self.composer.client.clone());
        let (projects, catalog) =
            tokio::try_join!(composer.projects(), self.source.profile_catalog(api))?;
        let body = request.deferred(&projects, &self.composer.info.id)?;
        Ok((body, catalog))
    }

    async fn prepare<'a>(
        &self,
        request: &'a SandboxRequest,
        project: &ProjectSource,
        api: &Api,
    ) -> Result<Deferred<'a>> {
        let (body, catalog) = match project {
            ProjectSource::Composer => self.resolve(request, api).await?,
            ProjectSource::Bot(name) => (
                request.bot_project(name),
                self.source.profile_catalog(api).await?,
            ),
        };
        self.profile.verify(&catalog)?;
        self.verify_context().await?;
        Ok(body)
    }

    async fn create(
        &self,
        request: &SandboxRequest,
        project: ProjectSource,
        cancelling: &AtomicBool,
    ) -> Result<Option<Confirmed>> {
        if cancelling.load(Ordering::Acquire) {
            return Ok(None);
        }
        let api = self.api();
        let prepared = self.prepare(request, &project, &api).await;
        if cancelling.load(Ordering::Acquire) {
            return Ok(None);
        }
        let body = prepared?;
        let created = self
            .source
            .reserve(&api, &body, self.profile.runs_in_cloud)
            .await?;
        body.verify_source(&created)?;
        Confirmed::created(
            created,
            request,
            &self.profile,
            self.source,
            self.owner(),
            project,
        )
        .map(Some)
    }

    async fn verify_context(&self) -> Result<Option<Presence>> {
        if self.source == Source::Cloud
            || self.composer.client.connection_id() != self.host.client.connection_id()
        {
            self.composer.verify().await?;
        }
        let presence = self.verify_account().await?;
        if let Some(presence) = &presence {
            self.composer.verify_membership(presence)?;
        }
        Ok(presence)
    }

    async fn verify_account(&self) -> Result<Option<Presence>> {
        if self.source == Source::Server {
            self.host.verify().await?;
        }
        let Some(cloud) = &self.cloud else {
            ensure!(self.source == Source::Server, "Sign in to Codevisor Cloud.");
            return Ok(None);
        };
        let presence = cloud.machines().await?;
        self.host.verify_membership(&presence)?;
        Ok(Some(presence))
    }
}

impl Host {
    fn verify_membership(&self, presence: &Presence) -> Result<()> {
        ensure!(
            presence.matches(&self.info)
                && presence
                    .machines
                    .iter()
                    .any(
                        |device| Some(&device.device_id) == self.info.cloud_device_id.as_ref()
                            && device.ephemeral.is_none()
                    ),
            "The machine’s Cloud account changed."
        );
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Deferred<'a> {
    #[serde(flatten)]
    launch: Launch,
    id: &'a str,
    defers_workspace: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    harness_id: Option<&'a str>,
    release_channel: &'a str,
}

impl Deferred<'_> {
    pub(super) fn verify_source(&self, record: &Sandbox) -> Result<()> {
        ensure!(
            record.repo_url == self.launch.repo_url,
            "The sandbox repository doesn’t match the selected project."
        );
        Ok(())
    }
}

impl SandboxRequest {
    pub(super) fn deferred(&self, projects: &[Project], composer_id: &str) -> Result<Deferred<'_>> {
        let mut matching = projects
            .iter()
            .filter(|p| p.id.eq_ignore_ascii_case(&self.project_id));
        let project = matching
            .next()
            .context("Choose a project on this machine.")?;
        ensure!(
            matching.next().is_none() && !project.is_bot && !project.name.trim().is_empty(),
            "Choose a project on this machine."
        );
        ensure!(
            !project.is_scratch
                || project
                    .locations
                    .iter()
                    .any(|location| location.server_id == composer_id
                        && !location.folder_path.trim().is_empty()),
            "The scratch project has no folder on this machine."
        );
        let launch = Launch::new(self.profile_id.clone(), project, String::new())
            .map_err(|invalid| anyhow!(invalid.message))?;
        Ok(self.with_launch(launch))
    }

    pub(super) fn bot_project(&self, name: &str) -> Deferred<'_> {
        self.with_launch(Launch {
            profile_id: self.profile_id.clone(),
            project_id: self.project_id.clone(),
            project_name: Some(name.to_owned()),
            repo_url: None,
            name: None,
            restore_from: None,
        })
    }

    fn with_launch(&self, launch: Launch) -> Deferred<'_> {
        Deferred {
            launch,
            id: &self.sandbox_id,
            defers_workspace: true,
            harness_id: self.harness_id.as_deref(),
            release_channel: &self.release_channel,
        }
    }
}
