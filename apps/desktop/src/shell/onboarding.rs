mod discovery;

use super::readiness::git;
use super::*;
use desktop_core::ConnectionId;
use desktop_onboarding::{
    Account, Answer, FailureStage, Onboarding, OnboardingEvent as Event, Screen,
};
use desktop_settings::SettingsTab;
use discovery::{Check, Discovery};
use gpui::{App, Subscription};
use std::time::Duration;

#[derive(Default)]
pub(super) struct Guide {
    pub pane: Option<Entity<Onboarding>>,
    task: Option<Task<()>>,
    models: Option<Subscription>,
    walkthrough: bool,
    suspended: Option<(ConnectionId, Entity<Onboarding>)>,
    questions: Option<(ConnectionId, desktop_onboarding::SeenQuestions)>,
}

impl Guide {
    fn change_server(&mut self, connecting: bool, has_desk: bool) {
        if !connecting {
            self.walkthrough = !has_desk;
        }
    }

    fn clear(&mut self) {
        self.pane = None;
        self.task = None;
        self.models = None;
        self.suspended = None;
    }

    fn observe(
        &mut self,
        connection: ConnectionId,
        status: &desktop_onboarding::FirstRunStatus,
    ) -> bool {
        if self
            .questions
            .as_ref()
            .is_none_or(|(id, _)| connection != *id)
        {
            self.questions = Some((connection, Default::default()));
        }
        self.questions.as_mut().unwrap().1.observe(status)
    }
}

impl Shell {
    pub(super) fn present(
        &mut self,
        screen: impl Into<Screen>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(pane) = &self.guide.pane {
            pane.update(cx, |pane, cx| pane.show(screen, cx));
        } else {
            let pane = cx.new(|cx| Onboarding::new(screen, cx));
            cx.subscribe_in(&pane, w, |shell, pane, event, w, cx| {
                if shell.guide.pane.as_ref() == Some(pane) && !shell.showing_account {
                    shell.onboarding_event(event, w, cx);
                }
            })
            .detach();
            self.guide.pane = Some(pane);
            self.update_cover(cx);
        }
        cx.notify();
    }

    pub(super) fn update_cover(&self, cx: &mut Context<Self>) {
        if let Some(index) = self.current {
            let visible = self.showing_account || self.guide.pane.is_some();
            self.desks[index]
                .desk
                .update(cx, |desk, cx| desk.set_account_visible(visible, cx));
        }
    }

    pub(super) fn leave_setup(&mut self, cx: &mut Context<Self>) {
        let visible = self.guide.pane.is_some();
        self.guide.clear();
        if visible {
            self.update_cover(cx);
            cx.notify();
        }
    }

    pub(super) fn welcome(&mut self, w: &mut Window, cx: &mut Context<Self>) -> bool {
        let preferences = &self.profile.read(cx).preferences;
        let seen = preferences.welcomed
            || !preferences.servers.is_empty()
            || preferences.last_server.is_some()
            || !preferences.remembered.is_empty()
            || preferences.cloud_origin.is_some();
        let Some(screen) = Screen::first_run(seen, self.account_state()) else {
            return false;
        };
        self.present(screen, w, cx);
        true
    }

    fn account_state(&self) -> Account {
        if Self::cloud_origin().is_none() {
            Account::Unavailable
        } else if self.cloud.is_some() {
            Account::SignedIn
        } else {
            Account::SignedOut
        }
    }

    fn mark_welcomed(&self, cx: &mut Context<Self>) {
        self.profile.update(cx, |profile, _| {
            if !profile.preferences.welcomed {
                profile.preferences.welcomed = true;
                profile.save();
            }
        });
    }

    pub(super) fn preparing_server(
        &mut self,
        phase: desktop_onboarding::Preparation,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.guide.task = None;
        self.present(Screen::Preparing(phase), w, cx);
    }

    pub(super) fn connecting_setup(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if !self.guide.walkthrough {
            return;
        }
        self.present(Screen::Connecting { slow: false }, w, cx);
        self.guide.task = Some(cx.spawn_in(w, async move |weak, cx| {
            cx.background_executor().timer(Duration::from_secs(5)).await;
            let _ = cx.update(|w, cx| {
                let _ = weak.update(cx, |shell, cx| {
                    if shell.connecting.is_some() {
                        shell.present(Screen::Connecting { slow: true }, w, cx);
                    }
                });
            });
        }));
    }

    pub(super) fn connection_failed(
        &mut self,
        message: String,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.guide.pane.is_some() && self.guide.walkthrough {
            self.present(
                Screen::Failure {
                    stage: FailureStage::Server,
                    message: message.clone(),
                },
                w,
                cx,
            );
        } else {
            self.leave_setup(cx);
        }
        self.error = Some(message);
        cx.notify();
    }

    fn current_client(&self, cx: &App) -> Option<Client> {
        Some(
            self.desks
                .get(self.current?)?
                .desk
                .read(cx)
                .connected_client(),
        )
    }

    fn matching_server(&self, id: ConnectionId, cx: &App) -> Option<&Server> {
        let server = self.desks.get(self.current?)?;
        (server.desk.read(cx).connected_client().connection_id() == id).then_some(server)
    }

    pub(super) fn check_first_run(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if std::mem::take(&mut self.guide.walkthrough) {
            self.show_setup(w, cx);
        } else if let Some(client) = self.current_client(cx)
            && !client.is_remote()
        {
            let check = if self.profile.read(cx).preferences.welcomed {
                Check::Questions
            } else {
                Check::Automatic
            };
            self.inspect_server(client, check, w, cx);
        }
    }

    pub(super) fn setup_changed(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.resetting
            || self.showing_account
            || self.connecting.is_some()
            || self.guide.suspended.is_some()
            || self.guide.task.is_some()
            || crate::confirm::active(cx)
        {
            return;
        }
        let Some(client) = self.current_client(cx).filter(|client| !client.is_remote()) else {
            return;
        };
        let check = if self.guide.pane.is_some() {
            Check::Poll
        } else {
            Check::Questions
        };
        self.inspect_server(client, check, w, cx);
    }

    pub(super) fn resume_setup(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some((id, pane)) = self.guide.suspended.take() else {
            return;
        };
        let Some(server) = self.matching_server(id, cx) else {
            self.leave_setup(cx);
            return;
        };
        let client = server.desk.read(cx).connected_client();
        let models = server.desk.update(cx, |desk, cx| {
            desk.harnesses_changed(cx);
            desk.setup_launcher().read(cx).model_status(id)
        });
        self.guide.pane = Some(pane.clone());
        self.update_cover(cx);
        pane.update(cx, |pane, cx| pane.finish_sign_in(id, models, cx));
        self.inspect_server(client, Check::Poll, w, cx);
        cx.notify();
    }

    pub(super) fn show_setup(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if self.resetting
            || self.showing_account
            || self.connecting.is_some()
            || crate::confirm::active(cx)
        {
            return;
        }
        self.machines.cancel_return();
        self.leave_setup(cx);
        if let Some(client) = self.current_client(cx) {
            self.present(Screen::Connecting { slow: false }, w, cx);
            self.inspect_server(client, Check::Requested, w, cx);
        } else {
            self.present(Screen::Welcome(self.account_state()), w, cx);
        }
    }

    fn inspect_server(
        &mut self,
        client: Client,
        check: Check,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let id = client.connection_id();
        let local = self.matching_server(id, cx).is_some_and(|server| {
            readiness::local_installation(&client, server.desk.read(cx).machine())
        });
        self.guide.task = Some(run_in(
            w,
            cx,
            async move {
                if matches!(check, Check::Poll) {
                    tokio::time::sleep(Duration::from_secs(1)).await;
                }
                Discovery::load(&client, check, local).await
            },
            move |shell, result, w, cx| {
                shell.guide.task = None;
                let Some(server) = shell.matching_server(id, cx) else {
                    return;
                };
                if matches!(check, Check::Automatic | Check::Questions)
                    && (shell.showing_account
                        || !server.desk.read(cx).can_present_setup()
                        || crate::confirm::active(cx))
                {
                    return;
                }
                let launcher = server.desk.read(cx).setup_launcher();
                let client = server.desk.read(cx).connected_client();
                let title = server.title.clone();
                let found = match result {
                    Ok(Some(found)) => found,
                    Ok(None) => return,
                    Err(_) if matches!(check, Check::Automatic | Check::Questions) => return,
                    Err(_) => {
                        shell.present(Screen::SetupUnavailable(id), w, cx);
                        return;
                    }
                };
                if let Discovery::First(status) = &found {
                    let fresh = shell.guide.observe(id, status);
                    if (check == Check::Questions
                        || check == Check::Automatic && !status.is_new_install())
                        && !fresh
                    {
                        return;
                    }
                }
                let next_check = found.next_check();
                if let (Check::Poll, Discovery::First(status)) = (check, &found) {
                    if let Some(pane) = &shell.guide.pane {
                        pane.update(cx, |pane, cx| pane.update_status(id, status.clone(), cx));
                    }
                } else {
                    let state = launcher.read(cx).model_status(id);
                    let setup = found.setup(&client, title, state);
                    shell.present(
                        if check == Check::Questions {
                            setup.questions_only()
                        } else {
                            setup
                        },
                        w,
                        cx,
                    );
                    shell.guide.models = Some(cx.observe(&launcher, move |shell, launcher, cx| {
                        if let Some(pane) = &shell.guide.pane {
                            let state = launcher.read(cx).model_status(id);
                            pane.update(cx, |pane, cx| pane.update_models(id, state, cx));
                        }
                    }));
                }
                match next_check {
                    Some(Check::AfterGit) => shell.wait_for_git(client, w, cx),
                    Some(next) => shell.inspect_server(client, next, w, cx),
                    None => {}
                }
            },
        ));
    }

    fn wait_for_git(&mut self, client: Client, w: &mut Window, cx: &mut Context<Self>) {
        let id = client.connection_id();
        self.guide.task = Some(run_in(
            w,
            cx,
            async move { git::wait(&client).await },
            move |shell, result, w, cx| {
                shell.guide.task = None;
                let Some(server) = shell.matching_server(id, cx) else {
                    return;
                };
                if result.is_err() {
                    shell.present(Screen::SetupUnavailable(id), w, cx);
                    return;
                }
                let client = server.desk.read(cx).connected_client();
                shell.present(Screen::Connecting { slow: false }, w, cx);
                shell.inspect_server(client, Check::AfterGit, w, cx);
            },
        ));
    }

    fn answer(&mut self, answer: Answer, w: &mut Window, cx: &mut Context<Self>) {
        let id = answer.connection();
        let Some(server) = self.matching_server(id, cx) else {
            return;
        };
        let client = server.desk.read(cx).connected_client();
        let request = answer.clone();
        self.guide.task = Some(run_in(
            w,
            cx,
            async move { request.send(&client).await },
            move |shell, result, w, cx| {
                shell.guide.task = None;
                let Some(server) = shell.matching_server(id, cx) else {
                    return;
                };
                let client = server.desk.read(cx).connected_client();
                let poll = result.as_ref().is_ok_and(Discovery::follow);
                if let Ok(status) = &result {
                    shell.guide.observe(id, status);
                }
                let result = result.map_err(|_| "Couldn’t save your choice. Try again.".into());
                if let Some(pane) = &shell.guide.pane {
                    pane.update(cx, |pane, cx| pane.finish_answer(&answer, result, cx));
                }
                if poll {
                    shell.inspect_server(client, Check::Poll, w, cx);
                }
            },
        ));
    }

    fn onboarding_event(&mut self, event: &Event, w: &mut Window, cx: &mut Context<Self>) {
        match event {
            Event::RetryServer => {
                if let Some(attempt) = &self.connecting {
                    attempt.retry();
                }
            }
            Event::Connect => {
                self.guide
                    .change_server(self.connecting.is_some(), self.current.is_some());
                self.show_connections(w, cx);
            }
            Event::Account => self.show_account(w, cx),
            Event::Dismiss | Event::ContinueAnyway(_) => {
                if matches!(event, Event::ContinueAnyway(_)) {
                    self.connecting = None;
                }
                self.mark_welcomed(cx);
                self.guide.walkthrough = false;
                self.leave_setup(cx);
                self.restore_focus(w, cx);
            }
            Event::TryAgain(_) => {
                self.leave_setup(cx);
                self.submit(w, cx);
            }
            Event::ReportIssue(_) => {
                cx.open_url("https://github.com/851-labs/codevisor/issues/new")
            }
            Event::ShowDataFolder => cx.reveal_path(&self.profile.read(cx).dir.clone()),
            Event::Answer(answer) => self.answer(answer.clone(), w, cx),
            Event::Harnesses(id)
            | Event::Projects(id)
            | Event::MachineSetup(id)
            | Event::SignInToClaude(id)
            | Event::GetStarted(id)
            | Event::RefreshSetup(id) => {
                let Some(server) = self.matching_server(*id, cx) else {
                    return;
                };
                let desk = server.desk.clone();
                if matches!(event, Event::RefreshSetup(_)) {
                    desk.read(cx)
                        .setup_launcher()
                        .update(cx, |launcher, cx| launcher.retry_models(cx));
                    self.show_setup(w, cx);
                    return;
                }
                self.mark_welcomed(cx);
                if matches!(event, Event::SignInToClaude(_)) {
                    self.guide.task = None;
                    self.guide.suspended = self.guide.pane.take().map(|pane| (*id, pane));
                    self.update_cover(cx);
                    cx.notify();
                } else {
                    self.leave_setup(cx);
                }
                desk.update(cx, |desk, cx| match event {
                    Event::GetStarted(_) => desk.get_started(w, cx),
                    Event::Projects(_) => desk.setup_settings(SettingsTab::Projects, false, w, cx),
                    Event::MachineSetup(_) => {
                        desk.setup_settings(SettingsTab::Machines, false, w, cx)
                    }
                    _ => desk.setup_settings(
                        SettingsTab::Harnesses,
                        matches!(event, Event::SignInToClaude(_)),
                        w,
                        cx,
                    ),
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Guide;

    #[test]
    fn cancelling_preparation_preserves_the_original_setup_request() {
        let mut guide = Guide::default();
        guide.change_server(true, false);
        assert!(!guide.walkthrough);
        guide.change_server(false, false);
        assert!(guide.walkthrough);
        guide.change_server(true, false);
        assert!(guide.walkthrough);
        guide.change_server(false, true);
        assert!(!guide.walkthrough);
    }
}
