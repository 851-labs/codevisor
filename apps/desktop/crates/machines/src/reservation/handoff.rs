use super::{
    Confirmed, Phase, Progress, ProjectSource, ReadySandbox, Reservation, Sandbox, Service,
    Workspace, workspace::Next, workspace_id,
};
use anyhow::{Result, bail, ensure};
use std::time::Duration;
use tokio::time::{Instant, sleep};

impl<S: Service> Reservation<S> {
    pub(super) async fn poll(&self, workspace: &str) -> Result<Option<ReadySandbox>> {
        self.advance(Some(workspace)).await
    }

    pub(super) async fn wait(&self, workspace: Option<&str>) -> Result<ReadySandbox> {
        loop {
            if let Some(ready) = self.advance(workspace).await? {
                return Ok(ready);
            }
            sleep(Duration::from_secs(1)).await;
        }
    }

    pub(super) async fn advance(&self, workspace: Option<&str>) -> Result<Option<ReadySandbox>> {
        let workspace = workspace.map(workspace_id).transpose()?;
        let mut progress = self.progress.lock().await;
        self.check_active()?;
        if let Phase::Claimed(id, ready) = &progress.phase {
            ensure!(
                Some(id) == workspace.as_ref(),
                "The sandbox belongs to another workspace."
            );
            return Ok(Some(ready.clone()));
        }
        self.prepare_handoff(&mut progress, workspace.as_deref())
            .await?;
        if let Phase::ClaimedRunner(record) = &mut progress.phase {
            return self
                .refresh_runner(record, workspace.as_deref())
                .await
                .map(Some);
        }
        let Phase::Reserved(proof, assignment) = &mut progress.phase else {
            bail!("This reservation is no longer available.");
        };
        assignment.begin(workspace.as_deref(), Instant::now())?;
        let ready = match self.ready_guest(proof, assignment).await? {
            Next::Wait => return Ok(None),
            Next::Stop(reason) => {
                if !assignment.claiming()
                    && let Some(removal) = proof.removal_candidate()
                {
                    self.service.destroy(removal).await?;
                }
                progress.phase = Phase::Closed;
                bail!(reason);
            }
            Next::Ready(ready) => ready,
        };
        if let Some(workspace) = workspace {
            self.link(proof, assignment, &workspace, &ready).await?;
            progress.phase = match proof.claimed_runner() {
                Some(record) => Phase::ClaimedRunner(record),
                None => Phase::Claimed(workspace, ready.clone()),
            };
        } else {
            *assignment = Workspace::HandedOff(None);
        }
        self.check_active()?;
        Ok(Some(ready))
    }

    pub(super) async fn refresh_runner(
        &self,
        previous: &mut Sandbox,
        workspace: Option<&str>,
    ) -> Result<ReadySandbox> {
        ensure!(
            matches!(self.project, ProjectSource::Composer)
                && workspace.is_some()
                && workspace == previous.workspace_id.as_deref(),
            "The sandbox belongs to another workspace."
        );
        let id = &self.request.sandbox_id;
        let candidate = self.service.read(id).await?;
        self.check_active()?;
        let ready = previous.runner_successor(&candidate)?;
        ensure!(
            self.service.registered(&candidate).await?,
            "The sandbox runner is offline."
        );
        self.check_active()?;
        let confirmed = self.service.read(id).await?;
        self.check_active()?;
        ensure!(
            candidate.runner_successor(&confirmed)? == ready,
            "The sandbox runner changed while checking its connection."
        );
        *previous = confirmed;
        Ok(ready)
    }

    async fn prepare_handoff(
        &self,
        progress: &mut Progress,
        workspace: Option<&str>,
    ) -> Result<()> {
        if let Some(workspace) = workspace {
            if matches!(self.project, ProjectSource::Bot(_)) {
                ensure!(
                    matches!(progress.phase, Phase::Reserved(_, Workspace::HandedOff(_))),
                    "Start the bot’s sandbox before linking its workspace."
                );
            }
            if matches!(progress.phase, Phase::Pending(Some(_))) {
                self.recover(progress, workspace).await?;
            }
        }
        self.ensure_created(progress).await
    }

    async fn ready_guest(&self, proof: &mut Confirmed, assignment: &mut Workspace) -> Result<Next> {
        let next = self.inspect(proof, assignment).await?;
        if !matches!(next, Next::Ready(_)) {
            return Ok(next);
        }
        let registered = self.service.registered(proof.record()).await?;
        self.check_active()?;
        if !registered {
            ensure!(
                matches!(assignment, Workspace::Registering { .. }),
                "The sandbox device is unavailable."
            );
            return Ok(Next::Wait);
        }
        if assignment.needs_guest_check() {
            return self.inspect(proof, assignment).await;
        }
        Ok(next)
    }

    async fn inspect(&self, proof: &mut Confirmed, assignment: &mut Workspace) -> Result<Next> {
        let record = proof.observe(self.service.read(&self.request.sandbox_id).await?)?;
        self.check_active()?;
        let next = assignment.next(record, Instant::now())?;
        if assignment.needs_guest_check() && matches!(next, Next::Ready(_)) {
            proof.verify_handoff()?;
        }
        Ok(next)
    }

    async fn link(
        &self,
        proof: &mut Confirmed,
        assignment: &mut Workspace,
        workspace: &str,
        ready: &ReadySandbox,
    ) -> Result<()> {
        if proof.record().workspace_id.is_some() {
            return Ok(());
        }
        if !assignment.claiming() {
            *assignment = Workspace::Claiming(workspace.to_owned());
        }
        self.check_active()?;
        let response = self
            .service
            .claim(&self.request.sandbox_id, workspace)
            .await?;
        let response = proof.observe(response)?;
        ensure!(
            response.workspace_id.as_deref() == Some(workspace)
                && ReadySandbox::verified(response)? == *ready,
            "Couldn’t confirm the sandbox workspace."
        );
        Ok(())
    }
}
