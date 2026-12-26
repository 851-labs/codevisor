use super::Desk;
use desktop_bots::ConnectBot;
use desktop_machines::WorkspaceSandbox;
use gpui::{App, Context, Window};
use std::{rc::Rc, time::Duration};

pub(super) struct Pending {
    request: Rc<ConnectBot>,
    sandbox: Option<WorkspaceSandbox>,
    resuming: Option<gpui::Task<()>>,
    _timeout: gpui::Task<()>,
}

impl Desk {
    pub(crate) fn accepts_rejoin(&self) -> bool {
        self.visible
            && self.bots.is_some()
            && !self.loading
            && self.offline.is_none()
            && !self.modal_open()
            && self.participates_in_fleet()
    }

    pub(crate) fn can_rejoin(&self, cx: &App, request: &ConnectBot) -> bool {
        self.accepts_rejoin()
            && self.selection.rejoin.is_none()
            && self.bot_sidebar.read(cx).offers(request)
    }

    pub(crate) fn begin_rejoin(
        &mut self,
        request: ConnectBot,
        guest: Option<(WorkspaceSandbox, gpui::Task<()>)>,
        cx: &mut Context<Self>,
    ) {
        let (sandbox, resuming) = guest.unzip();
        let seconds = if sandbox.is_some() { 180 } else { 45 };
        self.cancel_selection();
        let request = Rc::new(request);
        self.bot_sidebar
            .update(cx, |view, cx| view.connecting(&request, cx));
        let pending = Rc::downgrade(&request);
        let timeout = cx.spawn(async move |weak, cx| {
            cx.background_executor()
                .timer(Duration::from_secs(seconds))
                .await;
            let _ = weak.update(cx, |this, cx| {
                if pending.upgrade().is_some() {
                    this.rejoin_failed(
                        "Couldn’t reach the bot’s machine. Check Machines and try again.",
                        cx,
                    );
                }
            });
        });
        self.selection.rejoin = Some(Pending {
            request,
            sandbox,
            resuming,
            _timeout: timeout,
        });
        cx.notify();
    }

    pub(crate) fn reconnecting_bot(&self) -> Option<&ConnectBot> {
        self.selection
            .rejoin
            .as_ref()
            .map(|state| state.request.as_ref())
    }

    pub(crate) fn rejoining_guest(&self) -> Option<&WorkspaceSandbox> {
        self.selection.rejoin.as_ref()?.sandbox.as_ref()
    }

    pub(crate) fn waiting_for_guest(&self) -> bool {
        self.selection
            .rejoin
            .as_ref()
            .is_some_and(|s| s.resuming.is_some())
    }

    pub(crate) fn guest_dialing(&mut self, cx: &mut Context<Self>) {
        if let Some(state) = &mut self.selection.rejoin {
            state.resuming = None;
            cx.notify();
        }
    }

    pub(crate) fn rejoin_failed(&mut self, message: &str, cx: &mut Context<Self>) {
        self.selection.rejoin = None;
        self.notice = Some(message.into());
        self.bot_sidebar.update(cx, |_, cx| cx.notify());
        cx.notify();
    }

    pub(crate) fn finish_rejoin(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(request) = self.reconnecting_bot() else {
            return;
        };
        if !self.accepts_rejoin() {
            self.selection.rejoin = None;
            self.bot_sidebar.update(cx, |_, cx| cx.notify());
            return;
        }
        let connection = match self.bot_sidebar.read(cx).rejoined(request) {
            Ok(None) => return,
            Err(message) => return self.rejoin_failed(message, cx),
            Ok(Some(id)) => id,
        };
        let Some(peer) = self.peer(connection) else {
            return;
        };
        let remote = peer.read(cx);
        if remote.loading {
            return;
        }
        let expected =
            remote.owner.matches_bot_machine(request) && remote.accepts_bot_list(connection);
        let server = request.server.clone();
        let session = request.session().to_owned();
        self.selection.rejoin = None;
        if !expected || !self.open_bot_session(&server, connection, &session, window, cx) {
            self.rejoin_failed("The machine changed. Check its identity in Machines.", cx);
        }
    }
}
