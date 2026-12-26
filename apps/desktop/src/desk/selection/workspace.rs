use super::{Desk, Mode, Restore, Target, Workspace, resolve};
use crate::profile::sidebar::workspaces::{Offer, Request};
use desktop_machines::CloudSession;
use gpui::{Context, Task};
use std::{rc::Rc, time::Duration};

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

    pub(crate) fn workspace_connection_failed(&mut self, message: &str, cx: &mut Context<Self>) {
        self.selection.workspace = None;
        self.notice = Some(message.to_string());
        cx.notify();
    }

    pub(crate) fn cancel_workspace_connection(&mut self, cx: &mut Context<Self>) {
        self.selection.workspace = None;
        cx.notify();
    }

    pub(crate) fn workspace_restore(&self, request: &Request) -> Option<Restore> {
        let row = request.row();
        let saved = Workspace {
            id: row.id.clone(),
            project: row.project.clone(),
            archived: false,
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
