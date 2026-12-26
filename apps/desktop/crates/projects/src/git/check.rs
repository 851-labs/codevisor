use super::{
    Activity, CloneSheet, Job, Phase, Purpose, api, checkout::Destination, repository, source,
};
use desktop_ui::run;
use gpui::{App, Context, Window};

impl Purpose {
    pub(super) fn auto_clone(self, target: &Destination, check: &api::Check) -> bool {
        self == Self::Send
            && check.access.ok
            && check
                .source
                .as_ref()
                .is_some_and(|review| review.ready_for_send(target))
    }
}

impl CloneSheet {
    pub(crate) fn needs_review(&self) -> bool {
        !matches!(
            self.phase,
            Phase::Checking { .. } | Phase::Running(_) | Phase::Pushing { .. }
        )
    }

    pub(super) fn can_check(&self, cx: &App) -> bool {
        self.connected()
            && matches!(
                self.phase,
                Phase::Editing | Phase::Checked(_) | Phase::SignedIn(_)
            )
            && self.has_url(cx)
    }

    pub(super) fn can_start(&self, cx: &App) -> bool {
        self.purpose != Purpose::Access
            && self.publish.is_none()
            && self.phase.allows_clone(&self.target)
            && self.has_url(cx)
    }

    pub(super) fn check(&mut self, cx: &mut Context<Self>) {
        if self.publish.is_some() || !self.can_check(cx) {
            return;
        }
        let target = self.target.clone();
        let url = match &target.plan {
            Some(plan) => plan.url.clone(),
            None => self.url.read(cx).value().trim().to_owned(),
        };
        self.error = None;
        let purpose = self.purpose;
        let task = run(
            cx,
            async move {
                let mut check = api::check(target.verified().await?, &url).await?;
                if check.access.ok && target.plan.is_some() && purpose != Purpose::Access {
                    check.source = source::review(&target).await;
                }
                target.checked()?;
                Ok(check)
            },
            |this, result, cx| match result {
                Ok(check)
                    if this.purpose == Purpose::Access && check.access.ok && this.connected() =>
                {
                    this.phase = Phase::Checked(check);
                    cx.emit(repository::AccessGranted);
                }
                Ok(check) if this.purpose.auto_clone(&this.target, &check) => {
                    this.phase = Phase::Checked(check);
                    this.start_clone(None, cx);
                }
                Ok(check) => this.phase = Phase::Checked(check),
                Err(err) => {
                    this.phase = Phase::Editing;
                    this.error = Some(err.to_string());
                }
            },
        );
        self.phase = Phase::Checking { _task: task };
        cx.notify();
    }

    pub(super) fn confirm_sign_in(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let (Phase::Checked(check) | Phase::Reviewed(check, _)) = &mut self.phase else {
            return;
        };
        let Some(status) = check.status.take().filter(|s| s.supported) else {
            return;
        };
        self.phase = Phase::Confirm(status);
        window.focus(&self.focus, cx);
        cx.notify();
    }

    pub(super) fn sign_in(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Phase::Confirm(status) = &self.phase else {
            return;
        };
        let job = Job::SignIn(status.host.clone());
        window.focus(&self.focus, cx);
        self.start(job, Activity::Starting { installing: false }, cx);
    }
}
