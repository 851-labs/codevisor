use super::{Desk, Mode, Restore, Target, Workspace, resolve};
use crate::profile::sidebar::workspaces::{Offer, Request};
use desktop_machines::CloudSession;
use gpui::{Context, Task};
use std::{rc::Rc, time::Duration};

pub(super) enum WorkspaceNotice {
    Offline(Request),
    Failure(&'static str),
}

impl WorkspaceNotice {
    fn current(&self, offers: &[Offer]) -> bool {
        match self {
            Self::Offline(request) => offers.iter().any(|o| !o.connectable && o.contains(request)),
            Self::Failure(_) => true,
        }
    }

    fn message(&self) -> &'static str {
        match self {
            Self::Offline(_) => "This machine is offline. Try again when it reconnects.",
            Self::Failure(message) => message,
        }
    }
}

pub(super) struct Pending {
    request: Request,
    login: CloudSession,
    _timeout: Task<()>,
}

impl Desk {
    pub(crate) fn workspace_offers(&self) -> &[Offer] {
        &self.workspace_offers
    }

    pub(crate) fn set_workspace_offers(&mut self, offers: Rc<[Offer]>, cx: &mut Context<Self>) {
        if offers == self.workspace_offers {
            return;
        }
        if self
            .selection
            .workspace_notice
            .as_ref()
            .is_some_and(|notice| !notice.current(&offers))
        {
            self.selection.workspace_notice = None;
        }
        self.workspace_offers = offers;
        if let Some(picker) = self
            .overlay
            .as_ref()
            .and_then(crate::overlay::Overlay::palette_picker)
        {
            picker.update(cx, |_, cx| cx.emit(crate::picker::RefreshWorkspaces));
        }
        cx.notify();
    }

    pub(crate) fn accepts_workspace_connection(&self) -> bool {
        self.visible
            && !self.account_visible
            && !self.loading
            && self.offline.is_none()
            && !self.modal_open()
            && self.participates_in_fleet()
    }

    pub(crate) fn begin_workspace_connection(
        &mut self,
        request: Request,
        login: CloudSession,
        cx: &mut Context<Self>,
    ) {
        self.cancel_selection();
        let timeout = cx.spawn(async move |weak, cx| {
            cx.background_executor()
                .timer(Duration::from_secs(45))
                .await;
            let _ = weak.update(cx, |this, cx| {
                this.workspace_connection_failed(
                    "Couldn’t reach the workspace. Check Machines and try again.",
                    cx,
                )
            });
        });
        self.selection.workspace = Some(Pending {
            request,
            login,
            _timeout: timeout,
        });
        cx.notify();
    }

    pub(crate) fn connecting_workspace(&self) -> Option<&Request> {
        self.selection
            .workspace
            .as_ref()
            .map(|pending| &pending.request)
    }

    pub(crate) fn workspace_login_matches(&self, login: &CloudSession) -> bool {
        self.selection
            .workspace
            .as_ref()
            .is_some_and(|pending| pending.login.same_login(login))
    }

    pub(in crate::desk) fn workspace_notice(&self) -> Option<&'static str> {
        self.selection
            .workspace_notice
            .as_ref()
            .map(WorkspaceNotice::message)
    }

    pub(crate) fn workspace_connection_declined(
        &mut self,
        request: &Request,
        cx: &mut Context<Self>,
    ) {
        let notice = WorkspaceNotice::Offline(request.clone());
        if notice.current(&self.workspace_offers) {
            self.selection.workspace = None;
            self.selection.workspace_notice = Some(notice);
            cx.notify();
        } else {
            self.workspace_connection_failed(
                "Couldn’t start a connection. Check Machines and try again.",
                cx,
            );
        }
    }

    pub(crate) fn workspace_connection_failed(
        &mut self,
        message: &'static str,
        cx: &mut Context<Self>,
    ) {
        self.selection.workspace = None;
        self.selection.workspace_notice = Some(WorkspaceNotice::Failure(message));
        cx.notify();
    }

    pub(crate) fn cancel_workspace_connection(&mut self, cx: &mut Context<Self>) {
        self.selection.workspace = None;
        self.selection.workspace_notice = None;
        cx.notify();
    }

    pub(crate) fn workspace_restore(&self, request: &Request) -> Option<Restore> {
        let row = request.row();
        let saved = Workspace {
            id: row.id.clone(),
            project: row.project.clone(),
            archived: request.archived(),
            chat: None,
        };
        let focus = self
            .state
            .layouts
            .get(&saved.id)
            .map(|layout| layout.focus.as_str());
        let destination = resolve::workspace(
            self.verified_navigation()?,
            &self.machine.id,
            &saved,
            None,
            focus,
        )?;
        Some(Restore {
            connection: self.client.connection_id(),
            mode: Mode::Code,
            target: Target::Destination(Some(destination)),
            fallback: false,
            missing_bot: false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::WorkspaceNotice;
    use crate::profile::{Preferences, sidebar::workspaces::Offer};

    #[test]
    fn saved_sidebar_offline_warning_clears_on_recovery_or_revocation() {
        let mut prefs = Preferences::default();
        let mut offer = Offer::fixture(&["one"], &mut prefs, None);
        let request = offer.requests().next().unwrap();
        let notice = WorkspaceNotice::Offline(request);
        assert!(notice.current(std::slice::from_ref(&offer)));
        assert!(!notice.current(&[]));
        let replacement = Offer::fixture(&["one"], &mut prefs, None);
        assert!(!notice.current(&[replacement]));
        offer.connectable = true;
        assert!(!notice.current(&[offer]));
    }

    #[test]
    fn saved_sidebar_does_not_hide_an_unrelated_failure_after_a_presence_update() {
        let notice = WorkspaceNotice::Failure("The workspace changed.");
        assert!(notice.current(&[]));
    }
}
