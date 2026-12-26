use super::*;
use desktop_machines::WorkspaceWake;

impl Shell {
    pub(in crate::shell::machines) fn resume_guest(
        &mut self,
        id: Uuid,
        send: bool,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !self.returning_to_guest(id) {
            return;
        }
        let Some(active) = self.machines.guest.as_ref() else {
            return;
        };
        let State::Offer(target) = &active.state else {
            return;
        };
        if !self.verified_guest(target, None, cx)
            || !active.matches(target)
            || self.machines.connecting(&active.guest.device)
        {
            self.guest_retry();
            cx.notify();
            return;
        }
        let target = target.clone();
        let Some(active) = self.machines.guest.as_mut() else {
            return;
        };
        let drafts = self.profile.read(cx).drafts.clone();
        if send && !active.composer.queue(&drafts, cx) {
            cx.notify();
            return;
        }
        active.id = Uuid::new_v4();
        let next = active.id;
        active.state = State::Preparing(target.clone());
        let save = drafts.checkpoint();
        active.task = Some(cx.spawn_in(w, async move |weak, cx| {
            let saved = desktop_core::background(save).await.is_ok();
            let ready = saved
                && weak
                    .read_with(cx, |shell, cx| shell.can_resume_guest(next, cx))
                    .unwrap_or(false);
            let plan = if ready {
                desktop_core::background(target.prepare()).await.ok()
            } else {
                None
            };
            let result = match plan {
                Some(plan)
                    if weak
                        .read_with(cx, |shell, cx| shell.can_resume_guest(next, cx))
                        .unwrap_or(false) =>
                {
                    desktop_core::background(plan.ready()).await.ok()
                }
                _ => None,
            };
            if let Some(WorkspaceWake::Paused(target)) = result {
                let _ = cx.update(|w, cx| {
                    let _ = weak.update(cx, |shell, cx| {
                        if shell.can_resume_guest(next, cx) {
                            shell.offer_guest(Some(*target), w, cx);
                        } else if shell.returning_to_guest(next) {
                            shell.guest_retry();
                        }
                        cx.notify();
                    });
                });
                return;
            }
            let ready = matches!(result, Some(WorkspaceWake::Ready));
            for step in 0..=30 {
                let more = cx
                    .update(|_, cx| {
                        weak.update(cx, |shell, cx| shell.dial_guest(next, step, ready, cx))
                            .unwrap_or(false)
                    })
                    .unwrap_or(false);
                if !more {
                    return;
                }
                cx.background_executor().timer(Duration::from_secs(2)).await;
            }
        }));
        cx.notify();
    }

    fn can_resume_guest(&self, id: Uuid, cx: &App) -> bool {
        let Some(active) = self.machines.guest.as_ref() else {
            return false;
        };
        let target = match &active.state {
            State::Preparing(target) | State::Connecting(target) => target,
            _ => return false,
        };
        self.returning_to_guest(id)
            && active.matches(target)
            && self.verified_guest(target, None, cx)
            && active.composer.queued.iter().all(|message| {
                active
                    .chat
                    .address
                    .contains(&self.profile.read(cx).drafts, message)
            })
    }

    fn dial_guest(&mut self, id: Uuid, step: u8, ready: bool, cx: &mut Context<Self>) -> bool {
        if !self.returning_to_guest(id) {
            return false;
        }
        if !ready || step >= 30 || !self.can_resume_guest(id, cx) {
            self.guest_retry();
            cx.notify();
            return false;
        }
        let Some(active) = self.machines.guest.as_mut() else {
            return false;
        };
        if let State::Preparing(target) = &active.state {
            active.state = State::Connecting(target.clone());
            cx.notify();
        }
        let device = active.guest.device.clone();
        let sandbox = active.sandbox.clone();
        self.connect_sandbox_guest(&device, &sandbox, step.is_multiple_of(3), cx);
        true
    }
}
