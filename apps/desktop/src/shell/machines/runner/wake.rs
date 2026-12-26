use super::*;

impl Progress {
    pub(super) fn accepts(&self, next: &RunnerTarget) -> bool {
        self.waking
            .as_ref()
            .is_none_or(|woken| next.continues_wake(woken))
    }
}

impl Shell {
    pub(super) fn paused_runner(
        &mut self,
        paused: Box<PausedRunner>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(pending) = self.machines.runner.as_ref() else {
            return;
        };
        if !pending.progress.accepts(paused.target())
            || !matches!(
                pending
                    .route
                    .may_resume(paused.target(), pending.progress.target.as_ref()),
                Ok(true)
            )
        {
            return self.exit_runner(VERIFY, w, cx);
        }
        if matches!(pending.status, Status::Waking) && pending.progress.polls < 4 {
            return self.poll_runner(true, w, cx);
        }
        match self.runner_access(paused.target(), cx) {
            access::Access::Syncing => return self.wait_for_runner_roster(w, cx),
            access::Access::Connect => {}
            _ => return self.exit_runner(VERIFY, w, cx),
        }
        if let Some(current) = self.machines.runner.as_mut() {
            current.id = Uuid::new_v4();
            current.status = Status::Paused(paused);
            self.mount_runner_editor(w, cx);
        }
    }

    pub(super) fn can_wake_runner(&self, id: Uuid, request: &PausedRunner, cx: &App) -> bool {
        self.returning_to_runner(id)
            && !self.machines.connecting(&request.target().device)
            && self.runner_access(request.target(), cx) == access::Access::Connect
    }

    pub(super) fn wake_runner(
        &mut self,
        request: PausedRunner,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(pending) = &self.machines.runner else {
            return;
        };
        if !matches!(&pending.status, Status::Paused(active) if active.same_placement(&request)) {
            return;
        }
        if !self.can_wake_runner(pending.id, &request, cx) {
            return self.retry_runner();
        }
        let pending = self.machines.runner.as_mut().unwrap();
        let id = Uuid::new_v4();
        pending.id = id;
        pending.status = Status::Waking;
        pending.progress = Progress {
            waking: Some(request.target().clone()),
            ..Default::default()
        };
        let cloud = pending.cloud.clone();
        let route = pending.route.clone();
        pending.task = Some(cx.spawn_in(w, async move |weak, cx| {
            let expected = request.clone();
            let plan =
                desktop_core::background(async move { route.prepare_wake(cloud, &expected).await })
                    .await;
            let ready = match plan {
                Ok(Some(plan))
                    if weak
                        .read_with(cx, |shell, cx| shell.can_wake_runner(id, &request, cx))
                        .unwrap_or(false) =>
                {
                    desktop_core::background(plan.start()).await.is_ok()
                }
                Ok(None) => true,
                _ => false,
            };
            let _ = cx.update(|w, cx| {
                let _ = weak.update(cx, |shell, cx| {
                    if shell.returning_to_runner(id) {
                        if ready {
                            shell.poll_runner(false, w, cx);
                        } else {
                            shell.retry_runner();
                        }
                        cx.notify();
                    }
                });
            });
        }));
        cx.notify();
    }
}
