use super::{Choice, Launcher, Route, Start, Target};
use crate::launch::LaunchEvent;
use anyhow::{Context as _, Result, ensure};
use desktop_core::ConnectionId;
use desktop_projects::{SandboxGit, SandboxSignIn, SandboxSignInEvent};
use desktop_ui::{run, run_in};
use gpui::{Context, Entity, Focusable, Window, prelude::*};

const CHANGED: &str = "The project or sandbox host changed. Review the destination before sending.";

#[derive(Clone, PartialEq, Eq)]
struct Binding {
    account: String,
    profile: Choice,
    project: String,
    composer: ConnectionId,
    host: ConnectionId,
}

struct Check {
    binding: Binding,
    composer: Route,
    host: Route,
    name: String,
}

impl Check {
    async fn run(self) -> Result<Option<SandboxGit>> {
        SandboxGit::check(
            (self.composer.machine, self.composer.client),
            self.binding.project,
            (self.host.machine, self.host.client),
            self.name,
        )
        .await
    }
}

pub(super) struct Pending {
    binding: Binding,
    request: Start,
    prompt: Option<Entity<SandboxSignIn>>,
}

fn checkout(target: &Target) -> Option<&str> {
    match target {
        Target::Project(project, directory) if directory.is_git => Some(&project.id),
        _ => None,
    }
}

impl Launcher {
    fn git_check(&self) -> Result<Option<Check>> {
        let plan = self.draft.sandbox.as_ref().context(CHANGED)?;
        if plan.reservation.is_some() {
            return Ok(None);
        }
        let Some(project) = checkout(&self.draft.target) else {
            return Ok(None);
        };
        let composer = self.fleet.route(&self.draft.machine).context(CHANGED)?;
        let host_id = plan.choice.host.as_deref().unwrap_or(&self.draft.machine);
        let host = self
            .fleet
            .route(host_id)
            .context("Connect to the sandbox host to check Git sign-in.")?;
        let account = self.fleet.account.clone().context(CHANGED)?;
        let profile = self
            .fleet
            .catalog
            .profile(&plan.choice.profile)
            .context(CHANGED)?;
        ensure!(
            self.routed()
                && self.fleet.can_connect()
                && self.sandbox_unavailable().is_none()
                && !composer.client.is_runner()
                && !host.client.is_runner()
                && composer.client.connection_id() == self.client.connection_id()
                && plan.matches(profile, Some(&account)),
            "{CHANGED}"
        );
        Ok(Some(Check {
            composer: composer.clone(),
            host: host.clone(),
            name: profile.name.clone(),
            binding: Binding {
                account,
                profile: plan.choice.clone(),
                project: project.into(),
                composer: composer.client.connection_id(),
                host: host.client.connection_id(),
            },
        }))
    }

    pub(super) fn check_prewarm(&mut self, cx: &mut Context<Self>) {
        match self.git_check() {
            Ok(None) => self.start_prewarm(cx),
            Ok(Some(check)) => {
                let binding = check.binding.clone();
                self.sandbox.prewarm = Some(run(cx, check.run(), move |this, result, cx| {
                    this.sandbox.prewarm = None;
                    if matches!(result, Ok(None))
                        && this
                            .git_check()
                            .is_ok_and(|check| check.is_some_and(|value| value.binding == binding))
                    {
                        this.start_prewarm(cx);
                    }
                }));
            }
            Err(_) => {}
        }
    }

    pub(in crate::launch) fn review_sandbox(
        &mut self,
        request: Start,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let check = match self.git_check() {
            Ok(None) => return self.submit_sandbox(request, window, cx),
            Ok(Some(check)) => check,
            Err(error) => {
                self.send_error = Some(error.to_string());
                cx.emit(LaunchEvent::Failed);
                cx.notify();
                return;
            }
        };
        self.sandbox.prewarm = None;
        self.sandbox.message = Some("Checking Git sign-in…".into());
        self.sandbox.git = Some(Pending {
            binding: check.binding.clone(),
            request,
            prompt: None,
        });
        self.sending = Some(run_in(
            window,
            cx,
            check.run(),
            |this, result, window, cx| {
                this.sending = None;
                this.sandbox.message = None;
                if !this.git_review_current() {
                    this.stop_git_review(Some(CHANGED), cx);
                    return;
                }
                match result {
                    Ok(None) => this.git_ready(window, cx),
                    Ok(Some(git)) => this.ask_git(git, window, cx),
                    Err(error) => this.stop_git_review(Some(&error.to_string()), cx),
                }
            },
        ));
        cx.notify();
    }

    fn git_review_current(&self) -> bool {
        self.sandbox.git.as_ref().is_some_and(|pending| {
            pending.request.chat.ids == self.draft.identity
                && pending.request.target == self.draft.target
                && pending.request.client.connection_id() == self.client.connection_id()
                && self
                    .git_check()
                    .is_ok_and(|check| check.is_some_and(|check| check.binding == pending.binding))
        })
    }

    pub(in crate::launch) fn invalidate_git_review(&mut self, cx: &mut Context<Self>) {
        self.stop_git_review(Some(CHANGED), cx);
    }

    pub(super) fn stop_git_review(&mut self, message: Option<&str>, cx: &mut Context<Self>) {
        if self.sandbox.git.take().is_some() {
            self.sending = None;
            self.sandbox.message = None;
            self.send_error = message.map(str::to_owned);
            cx.emit(LaunchEvent::Failed);
            cx.notify();
        }
    }

    pub(in crate::launch) fn git_prompt(&self) -> Option<&Entity<SandboxSignIn>> {
        self.sandbox.git.as_ref()?.prompt.as_ref()
    }

    fn ask_git(&mut self, git: SandboxGit, window: &mut Window, cx: &mut Context<Self>) {
        let Some(pending) = self.sandbox.git.as_mut() else {
            return;
        };
        let view = cx.new(|cx| git.into_view(window, cx));
        cx.subscribe_in(
            &view,
            window,
            |this, source, event: &SandboxSignInEvent, w, cx| {
                if this.git_prompt() != Some(source) {
                    return;
                }
                match event {
                    SandboxSignInEvent::Ready => this.git_ready(w, cx),
                    SandboxSignInEvent::Cancel => this.stop_git_review(None, cx),
                }
            },
        )
        .detach();
        if self.focus.contains_focused(window, cx) {
            view.focus_handle(cx).focus(window, cx);
        }
        pending.prompt = Some(view);
    }

    fn git_ready(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.git_review_current() {
            self.stop_git_review(Some(CHANGED), cx);
            return;
        }
        if let Some(pending) = self.sandbox.git.take() {
            self.submit_sandbox(pending.request, window, cx);
            cx.notify();
        }
    }
}

#[cfg(test)]
mod tests;
