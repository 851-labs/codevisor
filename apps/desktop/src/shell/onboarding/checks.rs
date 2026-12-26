use super::*;
use desktop_onboarding::SeenQuestions;

#[derive(Default)]
pub(in crate::shell) struct Checks {
    pending: Option<Check>,
    pub(super) seen: SeenQuestions,
    revision: u64,
}

impl Checks {
    fn request(&mut self, check: Check) {
        debug_assert!(matches!(check, Check::Automatic | Check::Questions));
        self.revision = self.revision.wrapping_add(1);
        if self.pending != Some(Check::Automatic) {
            self.pending = Some(check);
        }
    }

    fn next(&self, showing_setup: bool) -> Option<Check> {
        self.pending
            .map(|check| if showing_setup { Check::Poll } else { check })
    }

    pub(super) fn finish(&mut self, check: Check, revision: u64, can_present: bool) -> bool {
        let current = revision == self.revision;
        if matches!(check, Check::Automatic | Check::Questions) && (!current || !can_present) {
            return false;
        }
        if current {
            self.pending = None;
        }
        true
    }
}

impl Shell {
    pub(in crate::shell) fn check_first_run(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if std::mem::take(&mut self.guide.walkthrough) {
            self.show_setup(w, cx);
        } else if let Some(index) = self.current {
            let desk = self.desks[index].desk.clone();
            let check = if self.profile.read(cx).preferences.welcomed {
                Check::Questions
            } else {
                Check::Automatic
            };
            self.request_setup_check(&desk, check, w, cx);
        }
    }

    pub(in crate::shell) fn setup_changed(
        &mut self,
        desk: &Entity<Desk>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.request_setup_check(desk, Check::Questions, w, cx);
    }

    fn request_setup_check(
        &mut self,
        desk: &Entity<Desk>,
        check: Check,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(server) = self.desks.iter_mut().find(|server| &server.desk == desk) else {
            return;
        };
        let view = desk.read(cx);
        if !view
            .connected_client()
            .is_local_installation(view.machine())
        {
            return;
        }
        server.checks.request(check);
        self.resume_questions(w, cx);
    }

    pub(super) fn inspect_server(
        &mut self,
        client: Client,
        check: Check,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let id = client.connection_id();
        let Some(server) = self.matching_server(id, cx) else {
            return;
        };
        let revision = server.checks.revision;
        let local = client.is_local_installation(server.desk.read(cx).machine());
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
                let can_present = shell.can_check_setup(cx);
                let Some(server) = shell.matching_server(id, cx) else {
                    return;
                };
                if !server.checks.finish(check, revision, can_present) {
                    shell.resume_questions(w, cx);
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
                    let fresh = server.checks.seen.observe(status);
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
                    None => shell.resume_questions(w, cx),
                }
            },
        ));
    }

    fn can_check_setup(&self, cx: &gpui::App) -> bool {
        !self.resetting
            && !self.showing_account
            && self.connecting.is_none()
            && self.guide.suspended.is_none()
            && !crate::confirm::active(cx)
            && self
                .current
                .is_some_and(|i| self.desks[i].desk.read(cx).can_present_setup())
    }

    pub(in crate::shell) fn resume_questions(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        let Some(server) = self.current.and_then(|i| self.desks.get(i)) else {
            return;
        };
        if self.guide.task.is_none()
            && let Some(check) = server.checks.next(self.guide.pane.is_some())
            && self.can_check_setup(cx)
        {
            let client = server.desk.read(cx).connected_client();
            self.inspect_server(client, check, w, cx);
        }
    }
}

#[cfg(test)]
mod tests;
