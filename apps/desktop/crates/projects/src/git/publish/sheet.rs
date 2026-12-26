use super::{Publish, Review};
use crate::git::{CloneSheet, Phase, Purpose};
use desktop_ui::run_in;
use gpui::{App, Context, Focusable, Window};
use std::sync::Arc;

impl CloneSheet {
    pub(crate) fn publishing(
        plan: Box<Publish>,
        for_send: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let purpose = if for_send {
            Purpose::Review
        } else {
            Purpose::Clone
        };
        let mut sheet = Self::build(plan.source.clone().into(), purpose, window, cx);
        sheet.publish = Some(plan);
        sheet
    }

    pub(in crate::git) fn review_push(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(plan) = self.publish.clone().filter(|_| self.can_check(cx)) else {
            return;
        };
        let url = self.url.read(cx).value().trim().to_owned();
        self.error = None;
        let task = run_in(
            window,
            cx,
            async move { plan.review(url).await },
            |this, result, window, cx| {
                if !this.connected() {
                    return;
                }
                this.phase = match result {
                    Ok((review, check))
                        if check.access.ok && review.url == this.url.read(cx).value().trim() =>
                    {
                        if !this.purpose.embedded() || this.url.focus_handle(cx).is_focused(window)
                        {
                            window.focus(&this.focus, cx);
                        }
                        Phase::Reviewed(check, Arc::new(review))
                    }
                    Ok((_, check)) if !check.access.ok => Phase::Checked(check),
                    Ok(_) => Phase::Editing,
                    Err(err) => {
                        this.error = Some(err.to_string());
                        Phase::Editing
                    }
                };
            },
        );
        self.phase = Phase::Checking { _task: task };
        cx.notify();
    }

    fn approved(&self, shown: &Arc<Review>, cx: &App) -> bool {
        self.connected()
            && matches!(&self.phase, Phase::Reviewed(check,current)
            if check.access.ok && Arc::ptr_eq(shown,current)
                && shown.url == self.url.read(cx).value().trim())
    }

    pub(in crate::git) fn push(
        &mut self,
        shown: &Arc<Review>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(plan) = self.publish.clone().filter(|_| self.approved(shown, cx)) else {
            return;
        };
        self.error = None;
        let review = shown.clone();
        let task = run_in(
            window,
            cx,
            async move { plan.push(&review).await },
            |this, result, window, cx| {
                if !this.connected() {
                    return;
                }
                match result {
                    Ok(target) if this.purpose.embedded() => {
                        *this = Self::for_send(target, false, window, cx)
                    }
                    Ok(target) => *this = Self::new(target, window, cx),
                    Err(err) => {
                        this.error = Some(err.to_string());
                        this.phase = Phase::Editing;
                        if !this.purpose.embedded() || this.focus.is_focused(window) {
                            crate::widgets::focus(&this.url, window, cx);
                        }
                    }
                }
            },
        );
        self.phase = Phase::Pushing { _task: task };
        cx.notify();
    }
}
