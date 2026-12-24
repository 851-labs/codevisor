mod handoff;
mod identity;
mod registration;
mod service;
mod workspace;

use crate::{
    ChatMachines, SandboxProfile,
    chat::Creator,
    operation::failure,
    sandbox::{Sandbox, valid_id},
};
use anyhow::{Result, anyhow, bail, ensure};
use desktop_core::ServerError;
use identity::Confirmed;
pub(crate) use identity::unclaimed;
pub(crate) use registration::Registration;
use service::Service;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use tokio::{sync::Mutex, task::JoinHandle, time::Instant};
use workspace::Workspace;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SandboxRequest {
    pub sandbox_id: String,
    pub profile_id: String,
    pub project_id: String,
    pub harness_id: Option<String>,
    pub release_channel: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReadySandbox {
    pub sandbox_id: String,
    pub device_id: String,
    pub remote_project_id: String,
}

#[derive(Clone)]
pub struct SandboxReservation(Arc<Reservation<Creator>>);

impl SandboxReservation {
    pub fn for_bot(catalog: &ChatMachines, request: SandboxRequest, name: &str) -> Result<Self> {
        let project = ProjectSource::bot(&request, name)?;
        let creator = catalog.available_creator(&request.profile_id)?;
        Self::draft(creator, request, project)
    }

    pub(crate) fn new(creator: Creator, request: SandboxRequest) -> Result<Self> {
        Self::draft(creator, request, ProjectSource::Composer)
    }

    fn draft(creator: Creator, request: SandboxRequest, project: ProjectSource) -> Result<Self> {
        let deferred = creator.profile.waits_for_send;
        Ok(Self(Arc::new(Reservation::new(
            creator,
            request,
            project,
            deferred,
            Phase::Draft,
        )?)))
    }

    pub(crate) fn pending(creator: Creator, request: SandboxRequest) -> Result<Self> {
        Ok(Self(Arc::new(Reservation::new(
            creator,
            request,
            ProjectSource::Composer,
            false,
            Phase::Pending(None),
        )?)))
    }

    pub fn sandbox_id(&self) -> &str {
        &self.0.request.sandbox_id
    }

    pub fn matches(
        &self,
        profile: &SandboxProfile,
        project_id: &str,
        release_channel: &str,
    ) -> bool {
        let request = &self.0.request;
        !self.0.cancelling.load(Ordering::Acquire)
            && request.project_id.eq_ignore_ascii_case(project_id)
            && request.release_channel == release_channel
            && self.0.service.profile.same_target(profile)
    }

    pub async fn prewarm(&self) -> Result<()> {
        self.0.prewarm().await.map_err(public_error)
    }

    pub async fn start_unclaimed(&self) -> Result<ReadySandbox> {
        self.0.wait(None).await.map_err(public_error)
    }

    pub async fn resume(&self, workspace_id: &str) -> Result<()> {
        self.0.resume(workspace_id).await.map_err(public_error)
    }

    pub async fn choose_harness(&self, harness_id: &str) -> Result<()> {
        self.0.choose(harness_id).await.map_err(public_error)
    }

    pub async fn poll(&self, workspace_id: &str) -> Result<Option<ReadySandbox>> {
        self.0.poll(workspace_id).await.map_err(public_error)
    }

    pub async fn claim(&self, workspace_id: &str) -> Result<ReadySandbox> {
        self.0.wait(Some(workspace_id)).await.map_err(public_error)
    }

    pub async fn cancel(&self) -> Result<()> {
        self.0.cancel().await.map_err(public_error)
    }
}

#[derive(Clone)]
enum ProjectSource {
    Composer,
    Bot(String),
}

impl ProjectSource {
    fn bot(request: &SandboxRequest, name: &str) -> Result<Self> {
        let name = name.trim();
        ensure!(
            !name.is_empty() && !name.contains(char::is_control),
            "A bot needs a name."
        );
        ensure!(
            valid_id(&request.project_id),
            "Invalid bot project identifier."
        );
        ensure!(request.harness_id.is_some(), "Choose an agent.");
        Ok(Self::Bot(name.to_owned()))
    }
}

struct Reservation<S> {
    service: S,
    request: SandboxRequest,
    project: ProjectSource,
    deferred: bool,
    cancelling: Arc<AtomicBool>,
    progress: Mutex<Progress>,
}

struct Progress {
    harness: Option<String>,
    phase: Phase,
}

type Creation = JoinHandle<Result<Option<Confirmed>>>;

enum Phase {
    Draft,
    Pending(Option<String>),
    Creating(Creation),
    Reserved(Confirmed, Workspace),
    Claimed(String, ReadySandbox),
    ClaimedRunner(Box<Sandbox>),
    Closed,
}

impl<S: Service> Reservation<S> {
    fn new(
        service: S,
        mut request: SandboxRequest,
        project: ProjectSource,
        deferred: bool,
        phase: Phase,
    ) -> Result<Self> {
        ensure!(
            valid_id(&request.sandbox_id)
                && !request.profile_id.trim().is_empty()
                && !request.project_id.trim().is_empty()
                && request
                    .harness_id
                    .as_deref()
                    .is_none_or(|id| !id.trim().is_empty()),
            "Invalid sandbox request."
        );
        ensure!(
            matches!(request.release_channel.as_str(), "stable" | "alpha"),
            "Unknown server update channel."
        );
        request.sandbox_id.make_ascii_lowercase();
        let harness = request.harness_id.clone();
        Ok(Self {
            service,
            request,
            project,
            deferred,
            cancelling: Arc::default(),
            progress: Mutex::new(Progress { harness, phase }),
        })
    }

    async fn prewarm(&self) -> Result<()> {
        let mut progress = self.progress.lock().await;
        self.check_active()?;
        if self.deferred {
            return Ok(());
        }
        self.ensure_created(&mut progress).await
    }

    async fn resume(&self, workspace: &str) -> Result<()> {
        ensure!(
            matches!(self.project, ProjectSource::Composer),
            "A bot needs a new sandbox."
        );
        let workspace = workspace_id(workspace)?;
        let mut progress = self.progress.lock().await;
        self.recover(&mut progress, &workspace).await
    }

    async fn recover(&self, progress: &mut Progress, workspace: &str) -> Result<()> {
        self.check_active()?;
        match &mut progress.phase {
            Phase::Draft | Phase::Pending(None) => {
                progress.phase = Phase::Pending(Some(workspace.to_owned()));
            }
            Phase::Pending(Some(id)) => {
                ensure!(id.as_str() == workspace, "The pending workspace changed.")
            }
            Phase::Reserved(_, assignment) => {
                return assignment.begin(Some(workspace), Instant::now());
            }
            Phase::Claimed(id, _) => {
                ensure!(
                    id.as_str() == workspace,
                    "The sandbox belongs to another workspace."
                );
                return Ok(());
            }
            Phase::ClaimedRunner(record) => {
                self.refresh_runner(record, Some(workspace)).await?;
                return Ok(());
            }
            Phase::Creating(_) | Phase::Closed => bail!("This reservation can’t be resumed."),
        }
        let proof = self.service.resume(&self.request, workspace).await?;
        self.check_active()?;
        if let Some(record) = proof.claimed_runner() {
            progress.phase = Phase::ClaimedRunner(record);
            return Ok(());
        }
        let mut assignment = Workspace::Deferred;
        assignment.begin(Some(workspace), Instant::now())?;
        progress.phase = Phase::Reserved(proof, assignment);
        Ok(())
    }

    async fn choose(&self, harness: &str) -> Result<()> {
        ensure!(!harness.trim().is_empty(), "Choose an agent.");
        let mut progress = self.progress.lock().await;
        self.check_active()?;
        if progress.harness.as_deref() == Some(harness) {
            return Ok(());
        }
        if matches!(progress.phase, Phase::Creating(_)) {
            self.ensure_created(&mut progress).await?;
        }
        match &mut progress.phase {
            Phase::Draft => {}
            Phase::Reserved(proof, Workspace::Deferred) => {
                let id = &self.request.sandbox_id;
                let current = proof.observe(self.service.read(id).await?)?;
                ensure!(
                    unclaimed(current) && (current.setting_up() || current.active()),
                    "The sandbox is no longer available."
                );
                self.check_active()?;
                let updated = proof.observe(self.service.choose(id, harness).await?)?;
                ensure!(unclaimed(updated), "The sandbox already has a workspace.");
            }
            _ => bail!("The sandbox selection is locked."),
        }
        progress.harness = Some(harness.to_owned());
        Ok(())
    }

    async fn cancel(&self) -> Result<()> {
        self.cancelling.store(true, Ordering::Release);
        let mut progress = self.progress.lock().await;
        progress.finish_creation().await?;
        if let Phase::Reserved(proof, assignment) = &mut progress.phase
            && proof.created_here()
            && !assignment.claiming()
        {
            let id = &self.request.sandbox_id;
            match self.service.read(id).await {
                Ok(record) => {
                    proof.observe(record)?;
                    if let Some(removal) = proof.removal_candidate() {
                        self.service.destroy(removal).await?;
                    }
                }
                Err(error) if missing(&error) => {}
                Err(error) => return Err(error),
            }
            progress.phase = Phase::Closed;
        }
        Ok(())
    }

    async fn ensure_created(&self, progress: &mut Progress) -> Result<()> {
        self.check_active()?;
        ensure!(
            !matches!(progress.phase, Phase::Pending(_)),
            "Resume the pending sandbox first."
        );
        if matches!(progress.phase, Phase::Draft) {
            let mut request = self.request.clone();
            request.harness_id.clone_from(&progress.harness);
            progress.phase = Phase::Creating(self.service.start(
                request,
                self.project.clone(),
                self.cancelling.clone(),
            ));
        }
        progress.finish_creation().await?;
        self.check_active()?;
        ensure!(
            !matches!(progress.phase, Phase::Closed),
            "This reservation is closed."
        );
        Ok(())
    }

    fn check_active(&self) -> Result<()> {
        ensure!(
            !self.cancelling.load(Ordering::Acquire),
            "Sandbox setup was cancelled."
        );
        Ok(())
    }
}

impl Progress {
    async fn finish_creation(&mut self) -> Result<()> {
        if let Phase::Creating(task) = &mut self.phase {
            let result = task.await;
            self.phase = Phase::Closed;
            if let Some(proof) = result.map_err(|_| anyhow!("Sandbox setup was interrupted."))?? {
                self.phase = Phase::Reserved(proof, Workspace::Deferred);
            }
        }
        Ok(())
    }
}

pub(super) fn workspace_id(id: &str) -> Result<String> {
    ensure!(valid_id(id), "Invalid workspace identifier.");
    Ok(id.to_ascii_lowercase())
}

fn missing(error: &anyhow::Error) -> bool {
    error
        .downcast_ref::<ServerError>()
        .is_some_and(|e| e.status == reqwest::StatusCode::NOT_FOUND)
}

pub(super) fn public_error(error: anyhow::Error) -> anyhow::Error {
    if error.is::<ServerError>() || error.is::<reqwest::Error>() {
        return anyhow!(failure(&error, "Couldn’t update the sandbox."));
    }
    error
}

#[cfg(test)]
mod tests;
