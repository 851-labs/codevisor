mod connect;
mod notification;
mod resolve;
mod workspace;
pub(super) use resolve::bot_workspace;

use super::{Desk, Destination};
use crate::profile::sidebar::{Bot, Chat, Code, Memory, Mode, Owner, Workspace};
use desktop_core::ConnectionId;
use gpui::{App, Context, Window};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Selection {
    pending: Option<Mode>,
    keep_code: bool,
    rejoin: Option<connect::Pending>,
    workspace: Option<workspace::Pending>,
    workspace_notice: Option<workspace::WorkspaceNotice>,
    notification: Option<notification::Pending>,
}

impl Selection {
    fn home_edit(&self, mode: Mode) -> bool {
        mode == Mode::Code
            && (self.keep_code
                || self.pending == Some(Mode::Code)
                || self.notification.is_some()
                || self.workspace.is_some())
    }
}

pub(crate) struct Restore {
    pub connection: ConnectionId,
    mode: Mode,
    target: Target,
    fallback: bool,
    missing_bot: bool,
}

#[derive(Debug, PartialEq, Eq)]
enum Target {
    Destination(Option<Destination>),
    Launch(Uuid),
}

impl Desk {
    fn mode(&self) -> Mode {
        if self.bots.is_some() {
            Mode::Bots
        } else {
            Mode::Code
        }
    }

    fn direct_scope(&self) -> Option<&str> {
        self.owner.direct_origin()
    }

    fn selection_memory<'a>(&self, cx: &'a App) -> Option<&'a Memory> {
        self.profile
            .read(cx)
            .preferences
            .sidebar
            .get(self.direct_scope())
    }

    fn chat_selection(&self, cx: &App) -> Option<Chat> {
        let pane = self.current()?;
        let session = pane.session_id()?.to_owned();
        let resource = pane.resource_server_id.as_deref();
        let connection = self.session_client(resource)?.connection_id();
        let owner = if connection == self.client.connection_id() {
            self.owner.clone()
        } else {
            let peer = self.peer(connection)?;
            let desk = peer.read(cx);
            if desk.client.connection_id() != connection
                || desk.offline.is_some()
                || desk.loading
                || !desk.routes.approved(desk.machine_id(), &desk.client)
                || desk.direct_scope().is_some()
                || self.direct_scope().is_some()
                || resource != Some(desk.machine_id())
            {
                return None;
            }
            desk.owner.clone()
        };
        Some(Chat { session, owner })
    }

    fn code_selection(&self, cx: &App) -> Option<Code> {
        let workspace = self.workspace();
        let launch = self.selected_launch();
        if self.selection.keep_code && workspace.is_none() && launch.is_none() {
            return None;
        }
        Some(Code {
            owner: self.owner.clone(),
            workspace: workspace.map(|ws| Workspace {
                id: ws.id.clone(),
                project: ws.project_id.clone(),
                archived: ws.is_archived,
                chat: self.chat_selection(cx),
            }),
            launch,
        })
    }

    pub(super) fn active_bot_id<'a>(&self, session: &str, cx: &'a App) -> Option<&'a str> {
        let target = self
            .bot_sidebar
            .read(cx)
            .session_destination(Some(self.machine_id()), session)?;
        (!target.is_archived && target.connection == self.client.connection_id())
            .then_some(target.id)
    }

    fn bot_selection(&self, cx: &App) -> Option<Bot> {
        let ws = self.workspace().filter(|ws| !ws.is_archived)?;
        let id = self.active_bot_id(ws.main_session_id.as_deref()?, cx)?;
        Some(Bot {
            owner: self.owner.clone(),
            id: id.to_owned(),
        })
    }

    pub(super) fn remember_selection(&self, cx: &mut Context<Self>) {
        if !self.visible
            || self.loading
            || self.offline.is_some()
            || self.history.is_switching()
            || self.selection.pending.is_some()
            || (self.client.is_relayed() && !self.routes.approved(self.machine_id(), &self.client))
        {
            return;
        }
        let mode = self.mode();
        let (code, bot) = match mode {
            Mode::Code => (self.code_selection(cx), None),
            Mode::Bots => (None, self.bot_selection(cx)),
        };
        self.write_selection(mode, code, bot, cx);
    }

    fn write_selection(
        &self,
        mode: Mode,
        code: Option<Code>,
        bot: Option<Bot>,
        cx: &mut Context<Self>,
    ) {
        let direct = self.direct_scope();
        self.profile.update(cx, |profile, _| {
            if profile
                .preferences
                .sidebar
                .edit(direct)
                .remember(mode, code, bot)
            {
                profile.save();
            }
        });
    }

    pub(crate) fn begin_selection(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        if let Some(mode) = self.selection_memory(cx).and_then(|s| s.mode) {
            self.request_mode(mode, w, cx);
        }
    }

    pub(super) fn switch_mode(&mut self, bots: bool, w: &mut Window, cx: &mut Context<Self>) {
        let mode = if bots { Mode::Bots } else { Mode::Code };
        if mode == self.mode() {
            return;
        }
        self.write_selection(mode, None, None, cx);
        self.request_mode(mode, w, cx);
        self.show(false, w, cx);
    }

    fn request_mode(&mut self, mode: Mode, w: &mut Window, cx: &mut Context<Self>) {
        self.clear_launch_selection();
        self.selection.rejoin = None;
        self.selection.workspace = None;
        self.selection.notification = None;
        self.selection.pending = Some(mode);
        self.state.selected = None;
        self.pending = None;
        self.pending_session = None;
        self.pending_tool = None;
        self.configure_mode(mode == Mode::Bots, w, cx);
        cx.notify();
    }

    pub(super) fn home_edited(&mut self, cx: &mut Context<Self>) {
        if self.visible && self.workspace().is_none() && self.selection.home_edit(self.mode()) {
            self.cancel_selection();
            self.visit_selection(cx);
            self.remember_selection(cx);
        }
    }

    pub(crate) fn cancel_selection(&mut self) {
        self.open_focus.cancel();
        self.selection = Selection::default();
    }

    pub(super) fn restoring_selection(&self) -> bool {
        self.selection.pending.is_some()
    }

    pub(crate) fn prepare_selection(
        &mut self,
        restore: &Restore,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.request_mode(restore.mode, w, cx);
    }

    pub(crate) fn apply_selection(
        &mut self,
        restore: Restore,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.configure_mode(restore.mode == Mode::Bots, w, cx);
        self.cancel_selection();
        self.selection.keep_code = restore.fallback;
        match restore.target {
            Target::Destination(destination) => self.select_destination(destination, w, cx),
            Target::Launch(id) => {
                self.select_launch(id, w, cx);
                if self.selected_launch() != Some(id) {
                    self.selection.keep_code = true;
                    self.select_destination(None, w, cx);
                }
            }
        }
        if restore.missing_bot {
            self.notice = Some("This bot’s conversation is unavailable on its machine.".into());
            cx.notify();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn typing_overrides_delayed_code_restoration_once_and_never_steals_bots_mode() {
        let mut state = Selection::default();
        assert!(!state.home_edit(Mode::Code));
        state.pending = Some(Mode::Code);
        assert!(state.home_edit(Mode::Code));
        assert!(!state.home_edit(Mode::Bots));
        state.pending = None;
        state.keep_code = true;
        assert!(state.home_edit(Mode::Code));
        assert!(!state.home_edit(Mode::Bots));
    }
}
