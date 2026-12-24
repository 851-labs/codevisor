mod git;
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
    #[serde(flatten)]
    pub choice: Choice,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cloud_account: Option<String>,
    channel: String,
    reservation: Option<Reserved>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Choice {
    pub profile: String,
    account: Option<String>,
    pub host: Option<String>,
    provider: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Reserved {
    id: String,
    project: String,
    harness: Option<String>,
}

impl Choice {
    pub(super) fn from_group(group: &desktop_machines::SandboxGroup) -> Self {
        Self {
            profile: group.profile_id.clone(),
            account: group.account_id.clone(),
            host: group.host_machine_id.clone(),
            provider: group.provider.clone(),
        }
    }

    fn from_profile(profile: &SandboxProfile) -> Self {
        Self {
            profile: profile.id.clone(),
            account: profile.account_id.clone(),
            host: profile.host_machine_id.clone(),
            provider: profile.provider.clone(),
        }
    }

    pub(super) fn plan(self, channel: &str, account: Option<String>) -> Plan {
        Plan {
            choice: self,
            cloud_account: account,
            channel: channel.into(),
            reservation: None,
        }
    }
}

impl Plan {
    pub(super) fn matches(&self, profile: &SandboxProfile, account: Option<&str>) -> bool {
        self.cloud_account
            .as_deref()
            .is_none_or(|id| Some(id) == account)
            && self.choice.profile == profile.id
            && self.choice.account == profile.account_id
            && self.choice.host == profile.host_machine_id
            && self.choice.provider == profile.provider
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
            profile_id: self.choice.profile.clone(),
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
    interactive: bool,
    git: Option<git::Pending>,
    machine: Option<SandboxReservation>,
    connecting: Option<(ReadySandbox, Start)>,
}

impl Setup {
    pub fn busy(&self) -> bool {
        self.connecting.is_some() || self.git.is_some()
    }
}

impl Launcher {
    pub(super) fn sandbox_unavailable(&self) -> Option<&str> {
        let plan = self.draft.sandbox.as_ref()?;
        if self.fleet.account.is_none() && cfg!(feature = "relay") {
            return Some("Sign in to Codevisor Cloud to use this sandbox.");
        }
        if !self.routed() || !self.fleet.can_connect() {
            return Some("Connect to an approved machine to use this sandbox.");
        }
        if self.fleet.loading_catalog() && plan.reservation.is_none() {
            return Some("Checking sandbox availability…");
        }
        let Some(profile) = self.fleet.catalog.profile(&plan.choice.profile) else {
            return Some(
                "This sandbox profile is unavailable. Choose another destination or refresh.",
            );
        };
        if !plan.matches(profile, self.fleet.account.as_deref()) {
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
            self.stop_sending();
            self.sandbox = Setup::default();
            cx.notify();
        }
    }

    pub(super) fn stop_sandbox_wait(&mut self, cx: &mut Context<Self>) {
        if self.sandbox.message.is_none() {
            return;
        }
        if self.sandbox.git.is_some() {
            self.stop_git_review(None, cx);
        } else if self.sandbox.prewarm.is_some() {
            self.clear_sandbox(cx);
            self.save_draft(cx);
        } else {
            self.stop_sending();
            self.sandbox.message = None;
            self.sandbox.connecting = None;
            self.send_error=Some("Stopped waiting. The sandbox may still be running. Retry to resume the same workspace.".into());
        }
        cx.notify();
    }

    pub(super) fn clear_sandbox(&mut self, cx: &mut Context<Self>) {
        self.cancel_prewarm(cx);
        self.sandbox.interactive = false;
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
        self.sandbox = Setup {
            interactive: self.sandbox.interactive,
            ..Setup::default()
        };
    }

    pub(super) fn select_sandbox(&mut self, id: &str, cx: &mut Context<Self>) {
        if self.configuration_locked() || self.draft.target.pane().is_some() || !self.routed() {
            return;
        }
        self.cancel_machine_switch();
        let Some(profile) = self.fleet.catalog.profile(id) else {
            self.fleet.notice = Some("Refresh the sandbox profiles and try again.".into());
            return;
        };
        if !self.fleet.can_connect() {
            self.fleet.notice = Some("Connect to an approved machine to use this sandbox.".into());
            return;
        }
        let plan =
            Choice::from_profile(profile).plan(&self.fleet.channel, self.fleet.account.clone());
        if self
            .draft
            .sandbox
            .as_ref()
            .is_some_and(|p| p.matches(profile, self.fleet.account.as_deref()))
        {
            self.fleet.notice = None;
            self.sandbox.interactive = true;
            self.remember_destination(cx);
            self.prewarm_sandbox(cx);
            return;
        }
        self.clear_sandbox(cx);
        self.fleet.notice = None;
        self.send_error = None;
        self.draft.identity = Default::default();
        self.draft.sandbox = Some(plan);
        self.sandbox.interactive = true;
        self.remember_destination(cx);
        self.save_draft(cx);
        self.prewarm_sandbox(cx);
    }

    pub(super) fn prewarm_sandbox(&mut self, cx: &mut Context<Self>) {
        let Some(plan) = &self.draft.sandbox else {
            return;
        };
        if !self.sandbox.interactive
            || self.configuration_locked()
            || self.sandbox_unavailable().is_some()
            || plan.reservation.is_some()
            || self.sandbox.machine.is_some()
            || self
                .fleet
                .catalog
                .profile(&plan.choice.profile)
                .is_none_or(|p| p.waits_for_send || !p.is_available())
        {
            return;
        }
        self.check_prewarm(cx);
    }

    fn start_prewarm(&mut self, cx: &mut Context<Self>) {
        if self.configuration_locked()
            || !self.sandbox.interactive
            || self.sandbox_unavailable().is_some()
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
            .profile(&plan.choice.profile)
            .context("Refresh the sandbox profiles before sending.")?;
        ensure!(
            plan.matches(profile, self.fleet.account.as_deref()),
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
                    this.stop_sending();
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
                this.stop_sending();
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
mod tests;
