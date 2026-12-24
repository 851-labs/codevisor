mod guest;

use super::{LaunchEvent, Launcher, Route, Target, start::Start};
use anyhow::{Context as _, Result, ensure};
use desktop_core::navigation::Project;
use desktop_machines::{ReadySandbox, SandboxProfile, SandboxRequest, SandboxReservation};
use desktop_ui::{run, run_in};
use gpui::{Context, Task, Window};
pub(super) use guest::{Guest, remote_project};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Plan {
    pub profile: String,
    account: Option<String>,
    host: Option<String>,
    provider: String,
    channel: String,
    reservation: Option<Reserved>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Reserved {
    id: String,
    project: String,
    harness: Option<String>,
}

impl Plan {
    fn new(profile: &SandboxProfile, channel: &str) -> Self {
        Self {
            profile: profile.id.clone(),
            account: profile.account_id.clone(),
            host: profile.host_machine_id.clone(),
            provider: profile.provider.clone(),
            channel: channel.into(),
            reservation: None,
        }
    }

    fn matches(&self, profile: &SandboxProfile) -> bool {
        self.profile == profile.id
            && self.account == profile.account_id
            && self.host == profile.host_machine_id
            && self.provider == profile.provider
    }

    fn request(&mut self, project: &str, harness: Option<String>) -> Result<SandboxRequest> {
        let reservation = self.reservation.get_or_insert_with(|| Reserved {
            id: Uuid::new_v4().to_string(),
            project: project.to_owned(),
            harness: harness.clone(),
        });
        ensure!(
            reservation.project.eq_ignore_ascii_case(project),
            "Choose the sandbox profile again for this project."
        );
        if harness.is_some() {
            reservation.harness = harness;
        }
        Ok(SandboxRequest {
            sandbox_id: reservation.id.clone(),
            profile_id: self.profile.clone(),
            project_id: reservation.project.clone(),
            harness_id: reservation.harness.clone(),
            release_channel: self.channel.clone(),
        })
    }
}

#[derive(Default)]
pub(super) struct Setup {
    pub message: Option<String>,
    prewarm: Option<Task<()>>,
    machine: Option<SandboxReservation>,
    connecting: Option<(ReadySandbox, Start)>,
}

impl Setup {
    pub fn busy(&self) -> bool {
        self.connecting.is_some()
    }
}

impl Launcher {
    pub(super) fn sandbox_unavailable(&self) -> Option<&str> {
        let plan = self.draft.sandbox.as_ref()?;
        if !self.routed() || !self.fleet.can_connect() {
            return Some("Connect to an approved machine to use this sandbox.");
        }
        let Some(profile) = self.fleet.catalog.profile(&plan.profile) else {
            return Some("Refresh the machine list to verify the sandbox profile.");
        };
        if !plan.matches(profile) {
            return Some("This sandbox profile changed. Review it before sending.");
        }
        if plan.reservation.is_none() && !profile.is_available() {
            return Some(
                profile
                    .availability
                    .reason()
                    .unwrap_or("Checking sandbox availability…"),
            );
        }
        None
    }

    pub(super) fn revoke_sandbox(&mut self, cx: &mut Context<Self>) {
        if self.draft.sandbox.is_some() {
            self.sending = None;
            self.sandbox = Setup::default();
            cx.notify();
        }
    }

    pub(super) fn stop_sandbox_wait(&mut self, cx: &mut Context<Self>) {
        if self.sandbox.message.is_none() {
            return;
        }
        if self.sandbox.prewarm.is_some() {
            self.clear_sandbox(cx);
            self.save_draft(cx);
        } else {
            self.sending = None;
            self.sandbox.message = None;
            self.sandbox.connecting = None;
            self.send_error=Some("Stopped waiting. The sandbox may still be running. Retry to resume the same workspace.".into());
        }
        cx.notify();
    }

    pub(super) fn clear_sandbox(&mut self, cx: &mut Context<Self>) {
        self.cancel_prewarm(cx);
        self.draft.sandbox = None;
    }

    pub(super) fn cancel_prewarm(&mut self, cx: &mut Context<Self>) {
        if let Some(machine) = self.sandbox.machine.take() {
            run(
                cx,
                async move { machine.cancel().await },
                |this, result, _| {
                    if result.is_err() {
                        this.send_error = Some(
                            "Couldn’t confirm sandbox cleanup. Review the machine in Sandboxes."
                                .into(),
                        );
                    }
                },
            )
            .detach();
        }
        if let Some(plan) = &mut self.draft.sandbox {
            plan.reservation = None;
        }
        self.sandbox = Setup::default();
    }

    pub(super) fn select_sandbox(&mut self, id: &str, cx: &mut Context<Self>) {
        if self.configuration_locked() || self.draft.target.pane().is_some() || !self.routed() {
            return;
        }
        let Some(profile) = self.fleet.catalog.profile(id) else {
            self.fleet.notice = Some("Refresh the sandbox profiles and try again.".into());
            return;
        };
        if !self.fleet.can_connect() {
            self.fleet.notice = Some("Connect to an approved machine to use this sandbox.".into());
            return;
        }
        let plan = Plan::new(profile, &self.fleet.channel);
        if self
            .draft
            .sandbox
            .as_ref()
            .is_some_and(|p| p.matches(profile))
        {
            self.fleet.notice = None;
            self.prewarm_sandbox(cx);
            return;
        }
        self.clear_sandbox(cx);
        self.fleet.notice = None;
        self.send_error = None;
        self.draft.identity = Default::default();
        self.draft.sandbox = Some(plan);
        self.save_draft(cx);
        self.prewarm_sandbox(cx);
    }

    pub(super) fn prewarm_sandbox(&mut self, cx: &mut Context<Self>) {
        let Some(plan) = &self.draft.sandbox else {
            return;
        };
        if self.configuration_locked()
            || self.sandbox_unavailable().is_some()
            || plan.reservation.is_some()
            || self.sandbox.machine.is_some()
            || self
                .fleet
                .catalog
                .profile(&plan.profile)
                .is_none_or(|p| p.waits_for_send || !p.is_available())
        {
            return;
        }
        let Target::Project(selection, _) = &self.draft.target else {
            return;
        };
        let project = selection.id.clone();
        let harness = self.selection.model().map(|m| m.harness.clone());
        match self.reservation(&project, harness, cx) {
            Err(error) => self.send_error = Some(error.to_string()),
            Ok((reservation, _)) => {
                self.sandbox.message = Some("Preparing sandbox…".into());
                let checkpoint = self.draft.store.checkpoint();
                self.sandbox.prewarm = Some(run(
                    cx,
                    async move {
                        checkpoint.await?;
                        reservation.prewarm().await
                    },
                    |this, result, cx| {
                        this.sandbox.prewarm = None;
                        this.sandbox.message = None;
                        if let Err(error) = result {
                            this.cancel_prewarm(cx);
                            this.save_draft(cx);
                            this.send_error = Some(error.to_string());
                        }
                    },
                ));
            }
        }
    }

    fn reservation(
        &mut self,
        project: &str,
        harness: Option<String>,
        cx: &mut Context<Self>,
    ) -> Result<(SandboxReservation, bool)> {
        ensure!(
            self.routed() && self.fleet.can_connect(),
            "Connect to an approved machine to use this sandbox."
        );
        let catalog = &self.fleet.catalog;
        ensure!(
            catalog.machine(&self.draft.machine).is_some_and(
                |row| row.is_current && row.connection_id == Some(self.client.connection_id())
            ),
            "Refresh the machine list before starting the sandbox."
        );
        let plan = self
            .draft
            .sandbox
            .as_mut()
            .context("Choose a sandbox profile.")?;
        let profile = catalog
            .profile(&plan.profile)
            .context("Refresh the sandbox profiles before sending.")?;
        ensure!(
            plan.matches(profile),
            "This sandbox profile changed. Review it before sending."
        );
        let resume = plan.reservation.is_some() && self.sandbox.machine.is_none();
        let mut next = plan.clone();
        let request = next.request(project, harness)?;
        let reservation = if let Some(machine) = &self.sandbox.machine {
            ensure!(
                machine.matches(profile, project, &plan.channel)
                    && machine.sandbox_id() == request.sandbox_id,
                "The sandbox changed. Choose the profile again."
            );
            machine.clone()
        } else if resume {
            catalog.restore(request)?
        } else {
            catalog.reserve(request)?
        };
        *plan = next;
        self.sandbox.machine = Some(reservation.clone());
        self.save_draft(cx);
        Ok((reservation, resume))
    }

    pub(super) fn submit_sandbox(
        &mut self,
        request: Start,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(project) = self.draft.target.selection() {
            let id = project.id.clone();
            self.claim_sandbox(request, &id, w, cx);
        } else if let Some(prior) = self
            .draft
            .sandbox
            .as_ref()
            .and_then(|p| p.reservation.as_ref())
        {
            let id = prior.project.clone();
            self.claim_sandbox(request, &id, w, cx);
        } else if let Some(route) = self.fleet.route(&self.draft.machine).cloned() {
            let id = self.draft.identity.project().to_owned();
            let checkpoint = self.draft.store.checkpoint();
            self.sending = Some(run_in(
                w,
                cx,
                async move {
                    checkpoint.await?;
                    route.verify().await?;
                    let project: Project = route
                        .client
                        .post("/v1/projects/scratch", &serde_json::json!({"id":id}))
                        .await?;
                    ensure!(
                        project.is_scratch
                            && project
                                .locations
                                .iter()
                                .any(|loc| loc.server_id == route.machine.id),
                        "The scratch project isn’t on this machine."
                    );
                    Ok(project.id)
                },
                move |this, result, w, cx| {
                    this.sending = None;
                    match result {
                        Ok(id) => this.claim_sandbox(request, &id, w, cx),
                        Err(error) => this.send_error = Some(error.to_string()),
                    }
                },
            ));
        } else {
            self.send_error = Some("Reconnect the machine before starting the sandbox.".into());
        }
    }

    fn claim_sandbox(
        &mut self,
        request: Start,
        project: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let workspace = request.chat.ids.workspace().to_owned();
        let harness = (!request.chat.harness.is_empty()).then(|| request.chat.harness.clone());
        let (reservation, resume) = match self.reservation(project, harness.clone(), cx) {
            Ok(pair) => pair,
            Err(error) => {
                self.send_error = Some(error.to_string());
                cx.notify();
                return;
            }
        };
        self.sandbox.prewarm = None;
        self.sandbox.message = Some("Starting sandbox…".into());
        let checkpoint = self.draft.store.checkpoint();
        self.sending = Some(run_in(
            w,
            cx,
            async move {
                checkpoint.await?;
                if resume {
                    reservation.resume(&workspace).await?;
                }
                if let Some(harness) = harness {
                    reservation.choose_harness(&harness).await?;
                }
                reservation.claim(&workspace).await
            },
            move |this, result, w, cx| {
                this.sending = None;
                this.sandbox.message = None;
                match result {
                    Err(error) => this.send_error = Some(error.to_string()),
                    Ok(ready) => {
                        let device = ready.device_id.clone();
                        let sandbox = ready.sandbox_id.clone();
                        this.sandbox.connecting = Some((ready, request));
                        this.sandbox.message = Some("Connecting to sandbox…".into());
                        this.sync_sandbox_route(w, cx);
                        if this.sandbox.busy() {
                            cx.emit(LaunchEvent::Connect {
                                device,
                                sandbox: Some(sandbox),
                            });
                        }
                    }
                }
            },
        ));
    }

    pub(super) fn sync_sandbox_route(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some((ready, _)) = &self.sandbox.connecting else {
            return;
        };
        let Some(route) = self.fleet.device(&ready.device_id).cloned() else {
            return;
        };
        let Some((ready, request)) = self.sandbox.connecting.take() else {
            return;
        };
        self.sandbox.message = None;
        let guest = Guest {
            ready,
            model: self.selection.model().map(|m| m.key()),
        };
        match guest.bind(request, &route) {
            Ok(request) if self.routed() => self.send_on(request, w, cx),
            Ok(_) => self.send_error = Some("The source machine disconnected.".into()),
            Err(error) => self.send_error = Some(error.to_string()),
        }
    }

    pub(super) fn sandbox_failed(
        &mut self,
        device: &str,
        message: &str,
        cx: &mut Context<Self>,
    ) -> bool {
        if self
            .sandbox
            .connecting
            .as_ref()
            .is_none_or(|(ready, _)| ready.device_id != device)
        {
            return false;
        }
        self.sandbox.connecting = None;
        self.sandbox.message = None;
        self.send_error = Some(message.into());
        cx.notify();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_restored_reservation_reuses_the_same_sandbox_and_rejects_a_changed_project() {
        let mut plan = Plan {
            profile: "p".into(),
            account: Some("account".into()),
            host: None,
            provider: "cloud".into(),
            channel: "alpha".into(),
            reservation: None,
        };
        let request = plan.request("project", Some("agent".into())).unwrap();
        let mut restored: Plan =
            serde_json::from_slice(&serde_json::to_vec(&plan).unwrap()).unwrap();
        assert_eq!(restored.request("project", None).unwrap(), request);
        assert!(restored.request("other", None).is_err());
        let next = restored.request("project", Some("new".into())).unwrap();
        assert_eq!(next.sandbox_id, request.sandbox_id);
        assert_eq!(next.release_channel, "alpha");
        assert_eq!(next.harness_id.as_deref(), Some("new"));
    }
}
