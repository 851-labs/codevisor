use super::*;
use pins::Review;
use roster::Target;
use std::time::Duration;

const REVIEW_AGAIN: Problem =
    Problem::Message("The machine changed. Review its current key before trusting it.");

impl AccountPane {
    /// Enable direct network paths only after the user grants permission.
    pub fn set_direct_paths_allowed(&mut self, allowed: bool, cx: &mut Context<Self>) {
        if self.direct_paths == allowed {
            return;
        }
        self.direct_paths = allowed;
        let Some(session) = &mut self.session else {
            return;
        };
        session.remotes.allow_direct_paths(allowed);
        self.reconcile_remotes(cx);
        cx.notify();
    }

    pub(super) fn select_machine(&mut self, target: &Target, cx: &mut Context<Self>) {
        if self.busy() || self.approval.is_some() || !matches!(self.page, Page::Home) {
            return;
        }
        let Some(session) = &mut self.session else {
            return;
        };
        let Some(machine) = session.roster.get(&target.device_id) else {
            return;
        };
        if &machine.target != target || session.is_local(machine.id()) {
            return;
        }
        self.error = None;
        if let Some(review) = session.remotes.review(machine) {
            self.page = Page::Trust(review);
        } else if let Some(event) = session.remotes.select(machine, |attempt| {
            let work = attempt.clone();
            desktop_ui::run(
                cx,
                async move { work.connect().await },
                move |pane, result, cx| {
                    if let Some(session) = &mut pane.session
                        && let Some(event) = session.remotes.finish(&attempt, result)
                    {
                        cx.emit(event);
                    }
                },
            )
        }) {
            cx.emit(event);
        }
        cx.notify();
    }

    pub(super) fn trust_key(&mut self, review: &Review, cx: &mut Context<Self>) {
        if self.busy() || !matches!(&self.page, Page::Trust(current) if current == review) {
            return;
        }
        let Some(session) = &mut self.session else {
            return;
        };
        if !session.review_current(review) {
            self.page = Page::Home;
            self.error = Some(REVIEW_AGAIN);
            cx.notify();
            return;
        }
        let Ok(pins) = session.remotes.pins.clone() else {
            return;
        };
        let review = review.clone();
        session.refresh = None;
        self.committing = true;
        self.run(
            cx,
            async move { pins.confirm(review).await },
            |pane, result, cx| {
                let Some(session) = &mut pane.session else {
                    return;
                };
                session.refresh = None;
                match result {
                    Ok(pins) => {
                        session.remotes.pins = Ok(pins);
                        pane.page = Page::Home;
                        pane.reconcile_remotes(cx);
                    }
                    Err(e) => pane.error = Some(e),
                }
                pane.refresh_machines(Duration::ZERO, cx);
            },
        );
    }

    pub(super) fn reconcile_remotes(&mut self, cx: &mut Context<Self>) {
        let Some(session) = &mut self.session else {
            return;
        };
        for event in session.remotes.reconcile(&session.roster) {
            cx.emit(event);
        }
        if let Page::Trust(review) = &self.page
            && !session.review_current(review)
        {
            self.page = Page::Home;
            self.error = Some(REVIEW_AGAIN);
        }
    }

    pub(super) fn close_remotes(&mut self, cx: &mut Context<Self>) {
        if let Some(session) = &mut self.session {
            for event in session.remotes.close() {
                cx.emit(event);
            }
        }
        if matches!(self.page, Page::Trust(_)) {
            self.page = Page::Home;
        }
    }
}

impl Session {
    fn review_current(&self, review: &Review) -> bool {
        self.roster
            .get(&review.id)
            .and_then(|machine| self.remotes.review(machine))
            .as_ref()
            == Some(review)
    }
}
