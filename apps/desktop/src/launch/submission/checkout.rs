#[cfg(test)]
mod tests;

use super::{LaunchEvent, Launcher, Start, copying::Opening};
use crate::launch::{ActiveDraft, Target};
use desktop_core::ConnectionId;
use desktop_projects::{
    MissingCheckout, ProjectDirectory, ProjectEvent, ProjectPicker, ProjectPreferences, Selection,
};
use desktop_ui::run_in;
use gpui::{App, AppContext, Context, Entity, Window};

const CHANGED: &str =
    "The draft or machine changed during project setup. Check the project and try again.";

pub(in crate::launch) struct Checkout {
    pub picker: Entity<ProjectPicker>,
    opening: Opening,
    request: Start,
    previous: Option<Selection>,
}

impl Opening {
    fn checkout_target(
        &self,
        draft: &ActiveDraft,
        connection: ConnectionId,
        selection: &Selection,
        directory: ProjectDirectory,
    ) -> Option<Target> {
        let missing = draft.target.missing()?;
        (draft.slot.is_some()
            && draft.machine == missing.machine_id
            && draft.expected_files.is_none()
            && self.matches(draft, connection)
            && selection.new_worktree == missing.new_worktree
            && !selection.id.trim().is_empty()
            && directory.is_git
            && !directory.path.trim().is_empty())
        .then(|| Target::Project(selection.clone(), directory))
    }
}

impl Launcher {
    pub(in crate::launch) fn review_checkout(&self, cx: &App) -> bool {
        self.checkout
            .as_ref()
            .is_some_and(|checkout| checkout.picker.read(cx).checkout_needs_review(cx))
    }

    pub(super) fn setup_checkout(
        &mut self,
        missing: MissingCheckout,
        request: Start,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let connection = request.client.connection_id();
        let Some(opening) = Opening::capture(&self.draft, connection) else {
            self.failed(anyhow::anyhow!(CHANGED), window, cx);
            return;
        };
        let previous = cx
            .try_global::<ProjectPreferences>()
            .and_then(|prefs| prefs.last_selection(&missing.machine_id))
            .cloned();
        self.sending = Some(run_in(
            window,
            cx,
            self.draft.store.checkpoint(),
            move |this, result, window, cx| {
                if let Err(err) = result {
                    this.failed(err, window, cx);
                    return;
                }
                if this.connection() != Some(connection)
                    || !opening.matches(&this.draft, connection)
                    || this.draft.slot.is_none()
                    || missing.machine_id != this.draft.machine
                    || this.fleet.route(&missing.machine_id).is_none_or(|route| {
                        route.client.connection_id() != connection || route.client.is_runner()
                    })
                {
                    this.failed(anyhow::anyhow!(CHANGED), window, cx);
                    return;
                }
                let picker = cx
                    .new(|cx| ProjectPicker::checkout(request.client.clone(), missing, window, cx));
                cx.subscribe_in(&picker, window, Self::checkout_event)
                    .detach();
                cx.observe(&picker, |_, _, cx| cx.notify()).detach();
                picker.update(cx, |picker, cx| {
                    picker.set_routes(this.fleet.projects(), window, cx)
                });
                this.sending = None;
                this.checkout = Some(Checkout {
                    picker,
                    opening,
                    request,
                    previous,
                });
            },
        ));
        cx.notify();
    }

    fn checkout_event(
        &mut self,
        picker: &Entity<ProjectPicker>,
        event: &ProjectEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(checkout) = self.checkout.as_ref().filter(|c| &c.picker == picker) else {
            return;
        };
        let selection = match event {
            ProjectEvent::Changed => return,
            ProjectEvent::Close | ProjectEvent::Selected(None) => {
                self.stop_sending();
                self.refresh_commands(cx);
                self.dismiss_commands(cx);
                self.focus(window, cx);
                cx.notify();
                return;
            }
            ProjectEvent::Selected(Some(selection)) => selection,
        };
        let connection = checkout.request.client.connection_id();
        let dir = picker.read(cx).directory(selection);
        let target = dir.and_then(|directory| {
            checkout.opening.checkout_target(
                &self.draft,
                self.client.connection_id(),
                selection,
                directory,
            )
        });
        let Some(target) = target.filter(|_| {
            self.connection() == Some(connection)
                && picker.read(cx).connection_id() == Some(connection)
                && picker.read(cx).machine_id() == self.draft.machine
        }) else {
            self.failed(anyhow::anyhow!(CHANGED), window, cx);
            return;
        };
        let Some(mut checkout) = self.checkout.take() else {
            return;
        };
        if picker.update(cx, |picker, cx| {
            picker.remember_checkout(checkout.previous.as_ref(), selection, cx)
        }) {
            cx.emit(LaunchEvent::CheckoutReady(connection, checkout.previous));
        }
        checkout.request.target = target.clone();
        self.draft.target = target;
        self.save_draft(cx);
        self.start_chat(checkout.request, window, cx);
        self.reset_skills(cx);
        cx.notify();
    }
}
