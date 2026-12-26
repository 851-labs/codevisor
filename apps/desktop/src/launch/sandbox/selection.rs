use super::{Choice, Launcher};
use gpui::Context;

impl Launcher {
    pub(in crate::launch) fn sandbox_connection_required(&self) -> &'static str {
        if !cfg!(feature = "relay") {
            "Starting a sandbox requires a build with Cloud machine support."
        } else if self.fleet.account.is_none() {
            "Sign in to Codevisor Cloud to use this sandbox."
        } else {
            "Connect to an approved machine to use this sandbox."
        }
    }

    pub(in crate::launch) fn sandbox_unavailable(&self) -> Option<&str> {
        let plan = self.draft.sandbox.as_ref()?;
        if !self.routed() || !self.fleet.can_connect() {
            return Some(self.sandbox_connection_required());
        }
        if plan.requires_review {
            return Some("Choose the sandbox profile again to confirm where this chat will run.");
        }
        if self.fleet.checking_profile(&plan.choice.profile) && plan.reservation.is_none() {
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

    pub(in crate::launch) fn select_sandbox(&mut self, id: &str, cx: &mut Context<Self>) {
        if self.configuration_locked() || self.draft.target.pane().is_some() || !self.routed() {
            return;
        }
        self.cancel_machine_switch();
        let Some(profile) = self.fleet.catalog.profile(id) else {
            self.fleet.notice = Some("Refresh the sandbox profiles and try again.".into());
            return;
        };
        let mut plan =
            Choice::from_profile(profile).plan(&self.fleet.channel, self.fleet.account.clone());
        plan.requires_review = !self.fleet.can_connect();
        if !plan.requires_review
            && self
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
        self.sandbox.interactive = !plan.requires_review;
        self.draft.sandbox = Some(plan);
        if self.sandbox.interactive {
            self.remember_destination(cx);
        } else {
            self.draft.initial = None;
        }
        self.save_draft(cx);
        self.prewarm_sandbox(cx);
    }
}
