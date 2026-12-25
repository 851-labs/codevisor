use super::*;

impl Recovery {
    pub(in crate::shell::machines) fn active_composer(
        &mut self,
        id: Uuid,
    ) -> Option<&mut Composer> {
        (self.id == id && matches!(self.status, Status::Paused(_))).then_some(&mut self.composer)
    }
}

impl Shell {
    pub(super) fn mount_runner_editor(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(active) = &mut self.machines.runner {
            let drafts = self.profile.read(cx).drafts.clone();
            active.composer.mount(active.id, &drafts, w, cx);
        }
    }

    pub(in crate::shell::machines) fn send_to_runner(
        &mut self,
        id: Uuid,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.returning_to_runner(id) {
            return;
        }
        let Some(pending) = &self.machines.runner else {
            return;
        };
        let Status::Paused(paused) = &pending.status else {
            return;
        };
        if !self.can_wake_runner(id, paused, cx) {
            self.retry_runner();
            cx.notify();
            return;
        }
        let paused = paused.clone();
        let Some(pending) = &mut self.machines.runner else {
            return;
        };
        let composer = &mut pending.composer;
        let drafts = &self.profile.read(cx).drafts;
        if !composer.queue(drafts, cx) {
            cx.notify();
            return;
        }
        let checkpoint = drafts.checkpoint();
        let saving = Uuid::new_v4();
        pending.id = saving;
        pending.status = Status::Saving(paused);
        pending.task = Some(run_in(w, cx, checkpoint, move |shell, result, w, cx| {
            if !shell.returning_to_runner(saving) {
                return;
            }
            let Some(pending) = &mut shell.machines.runner else {
                return;
            };
            let Status::Saving(paused) = &pending.status else {
                return;
            };
            let request = paused.clone();
            pending.status = Status::Paused(request.clone());
            if result.is_err() {
                pending.composer.error = Some(
                    "Couldn’t save this message on this device. Retry before closing the app."
                        .into(),
                );
                return;
            }
            if !pending.composer.queued.first().is_some_and(|msg| {
                pending
                    .composer
                    .address
                    .contains(&shell.profile.read(cx).drafts, msg)
            }) {
                return shell.exit_runner(VERIFY, w, cx);
            }
            shell.wake_runner(*request, w, cx);
        }));
        cx.notify();
    }

    pub(super) fn finish_runner_return(
        &mut self,
        index: usize,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(pending) = self.machines.runner.take() else {
            return;
        };
        self.select(Some(index), w, cx);
        if let Some(message) = pending.composer.queued.into_iter().next()
            && !self.desks[index].desk.update(cx, |desk, cx| {
                desk.deliver_runner_message(
                    &pending.chat,
                    &pending.composer.address,
                    message,
                    w,
                    cx,
                )
            })
        {
            self.warning =
                Some("The chat reopened. Review the pending message before retrying.".into());
        }
    }
}
