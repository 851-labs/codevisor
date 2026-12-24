use super::{Desk, Launcher};
use gpui::{App, Context, Entity, PromptButton, PromptLevel, Window};

impl Desk {
    fn reviewing_home(&self, launcher: &Entity<Launcher>, cx: &App) -> bool {
        self.visible
            && self.workspace().is_none()
            && self.bots.is_none()
            && self.selected_launch().is_none()
            && &self.home == launcher
            && self.offline.is_none()
            && !self.modal_open()
            && self.client.machine_scope(&self.machine).is_some()
            && launcher.read(cx).can_recover(cx)
    }

    pub(in crate::desk) fn review_legacy_draft(
        &mut self,
        launcher: &Entity<Launcher>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if w.has_active_prompt() || !self.reviewing_home(launcher, cx) {
            return;
        }
        let store = self.profile.read(cx).drafts.clone();
        let Some(request) = store.legacy_home(&self.owner) else {
            return;
        };
        let answer=w.prompt(PromptLevel::Warning,"Recover this draft on the current connection?",
            Some("This draft was saved before Codevisor tracked connections separately. You can review the text, attachments and project here. Nothing will be sent."),
            &[PromptButton::cancel("Cancel"),PromptButton::new("Recover")],cx);
        let launcher = launcher.clone();
        let client = self.client.clone();
        cx.spawn_in(w, async move |view, cx| {
            if !matches!(answer.await, Ok(1)) {
                return;
            }
            let verified =
                desktop_core::background(async move { client.verify_connection().await }).await;
            let _ = view.update_in(cx, |desk, window, cx| {
                if !desk.reviewing_home(&launcher, cx) {
                    return;
                }
                if verified.is_err() || !store.recover_home(&desk.owner, request) {
                    desk.notice = Some(
                        "The draft or machine changed. Check this connection before recovering."
                            .into(),
                    );
                } else {
                    desk.replace_home(window, cx);
                    desk.focus_current(window, cx);
                }
                cx.notify();
            });
        })
        .detach();
    }
}
