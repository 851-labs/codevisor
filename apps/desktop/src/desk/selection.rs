mod connect;
mod notification;
mod resolve;
mod workspace;
pub(super) use resolve::bot_workspace;

use super::{
    Desk, Destination,
    panels::{Header, Panels, Side},
};
use crate::profile::{
    ServerState,
    sidebar::{Bot, Chat, Code, Memory, Mode, Owner, Workspace},
};
use desktop_core::ConnectionId;
use gpui::{App, Context, Window};
use gpui_component::WindowExt;
use uuid::Uuid;

#[derive(Default)]
pub(super) struct Selection {
    pending: Option<ModeRequest>,
    keep_code: bool,
    rejoin: Option<connect::Pending>,
    workspace: Option<workspace::Pending>,
    workspace_notice: Option<workspace::WorkspaceNotice>,
    notification: Option<notification::Pending>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ModeRequest {
    Restore(Mode),
    Switch(Mode),
}

impl ModeRequest {
    fn mode(self) -> Mode {
        match self {
            Self::Restore(mode) | Self::Switch(mode) => mode,
        }
    }

    fn resolve(self, mut restore: Restore, panels: Panels) -> Restore {
        if self == Self::Switch(restore.mode) && panels.drawer == Some(Side::Sidebar) {
            restore.presentation = Presentation::Sidebar;
        }
        restore
    }
}

impl Selection {
    fn home_edit(&self, mode: Mode) -> bool {
        mode == Mode::Code
            && (self.keep_code
                || self.pending.map(ModeRequest::mode) == Some(Mode::Code)
                || self.notification.is_some()
                || self.workspace.is_some())
    }
}

pub(crate) struct Restore {
    pub connection: ConnectionId,
    mode: Mode,
    presentation: Presentation,
    target: Target,
    fallback: bool,
    missing_bot: bool,
}

impl Restore {
    fn new(connection: ConnectionId, mode: Mode, target: Target) -> Self {
        Self {
            connection,
            mode,
            target,
            presentation: Presentation::Destination,
            fallback: false,
            missing_bot: false,
        }
    }

    fn presentation(
        &self,
        pending: Option<ModeRequest>,
        current: Mode,
        panels: Panels,
    ) -> Option<Presentation> {
        let request = pending?;
        if self.mode != current || request.mode() != current {
            return None;
        }
        Some(match (request, panels.drawer) {
            (ModeRequest::Switch(_), Some(Side::Sidebar)) | (ModeRequest::Restore(_), None) => {
                self.presentation
            }
            _ => Presentation::Destination,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Presentation {
    Destination,
    Sidebar,
}

impl Presentation {
    fn restore_sidebar(self, panels: &mut Panels, state: &ServerState) -> bool {
        if self != Self::Sidebar || panels.drawer.is_some() {
            return false;
        }
        let mut compact = *panels;
        compact.drawer = Some(Side::Sidebar);
        if compact.header(Side::Sidebar, state) != Some(Header::DrawerModePicker) {
            return false;
        }
        panels.drawer = Some(Side::Sidebar);
        true
    }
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
            self.request_mode(ModeRequest::Restore(mode), w, cx);
        }
    }

    pub(super) fn switch_mode(&mut self, bots: bool, w: &mut Window, cx: &mut Context<Self>) {
        let mode = if bots { Mode::Bots } else { Mode::Code };
        if mode == self.mode() {
            return;
        }
        self.write_selection(mode, None, None, cx);
        self.request_mode(ModeRequest::Switch(mode), w, cx);
        self.show(false, w, cx);
    }

    fn request_mode(&mut self, request: ModeRequest, w: &mut Window, cx: &mut Context<Self>) {
        self.clear_launch_selection();
        self.selection.rejoin = None;
        self.selection.workspace = None;
        self.selection.notification = None;
        self.selection.pending = Some(request);
        self.state.selected = None;
        self.pending = None;
        self.pending_session = None;
        self.pending_tool = None;
        self.configure_mode(request.mode() == Mode::Bots, w, cx);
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
        self.request_mode(ModeRequest::Restore(restore.mode), w, cx);
    }

    pub(crate) fn apply_selection(
        &mut self,
        restore: Restore,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let Some(presentation) =
            restore.presentation(self.selection.pending, self.mode(), self.panels)
        else {
            return;
        };
        let picker = self.mode_picker_focused(w);
        let focus = w.focused(cx).filter(|handle| {
            (picker || self.panels.drawer == Some(Side::Sidebar)) && handle.is_rendered(w)
        });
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
        if self.mode() == restore.mode
            && self.can_use_sidebar(cx)
            && !w.has_active_prompt()
            && !w.has_active_dialog(cx)
            && (presentation.restore_sidebar(&mut self.panels, &self.state)
                || (picker && self.docked_sidebar()))
        {
            focus.as_ref().unwrap_or(&self.focus).focus(w, cx);
            cx.notify();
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

    fn workspace(mode: Mode) -> Restore {
        let connection = desktop_core::Client::worktree(4321, 41, "boot".into())
            .unwrap()
            .connection_id();
        let destination = Destination {
            workspace: "notes".into(),
            pane: "main".into(),
        };
        Restore::new(connection, mode, Target::Destination(Some(destination)))
    }

    #[test]
    fn switching_modes_keeps_the_compact_sidebar_over_the_restored_workspace() {
        let state = ServerState::default();
        let mut panels = Panels::new(540.);
        panels.drawer = Some(Side::Sidebar);
        for mode in [Mode::Bots, Mode::Code] {
            let request = ModeRequest::Switch(mode);
            let plan = request.resolve(workspace(mode), panels);
            let presentation = plan.presentation(Some(request), mode, panels).unwrap();
            panels.drawer = None;
            assert!(presentation.restore_sidebar(&mut panels, &state));
            assert_eq!(
                panels.header(Side::Sidebar, &state),
                Some(Header::DrawerModePicker)
            );
            assert!(!state.sidebar);
        }
    }

    #[test]
    fn a_delayed_mode_restore_respects_dismissal_replacement_and_cancellation() {
        let request = ModeRequest::Switch(Mode::Bots);
        let mut panels = Panels::new(540.);
        panels.drawer = Some(Side::Sidebar);
        let plan = request.resolve(workspace(Mode::Bots), panels);
        assert_eq!(plan.presentation(None, Mode::Bots, panels), None);
        assert_eq!(plan.presentation(Some(request), Mode::Code, panels), None);
        assert_eq!(
            plan.presentation(Some(ModeRequest::Switch(Mode::Code)), Mode::Bots, panels),
            None
        );

        for drawer in [None, Some(Side::Inspector)] {
            panels.drawer = drawer;
            assert_eq!(
                plan.presentation(Some(request), Mode::Bots, panels),
                Some(Presentation::Destination)
            );
            let closed = request.resolve(workspace(Mode::Bots), panels);
            assert_eq!(
                closed.presentation(Some(request), Mode::Bots, panels),
                Some(Presentation::Destination)
            );
        }
    }

    #[test]
    fn only_a_mode_switch_carries_the_sidebar_to_a_compact_peer() {
        let state = ServerState::default();
        let mut source = Panels::new(540.);
        source.drawer = Some(Side::Sidebar);
        let request = ModeRequest::Restore(Mode::Code);
        let mut peer = Panels::new(540.);
        let explicit = workspace(Mode::Code);
        let startup = request.resolve(workspace(Mode::Code), source);
        for plan in [explicit, startup] {
            assert_eq!(
                plan.presentation(Some(request), Mode::Code, peer),
                Some(Presentation::Destination)
            );
        }

        let plan = ModeRequest::Switch(Mode::Code).resolve(workspace(Mode::Code), source);
        let presentation = plan.presentation(Some(request), Mode::Code, peer).unwrap();
        assert!(presentation.restore_sidebar(&mut peer, &state));
        assert_eq!(peer.drawer, Some(Side::Sidebar));
        peer.drawer = Some(Side::Inspector);
        assert!(!presentation.restore_sidebar(&mut peer, &state));
        assert_eq!(peer.drawer, Some(Side::Inspector));
        let mut docked = Panels::new(1100.);
        assert!(!presentation.restore_sidebar(&mut docked, &state));
        assert_eq!(docked.drawer, None);
    }

    #[test]
    fn typing_overrides_delayed_code_restoration_once_and_never_steals_bots_mode() {
        let mut state = Selection::default();
        assert!(!state.home_edit(Mode::Code));
        state.pending = Some(ModeRequest::Restore(Mode::Code));
        assert!(state.home_edit(Mode::Code));
        assert!(!state.home_edit(Mode::Bots));
        state.pending = None;
        state.keep_code = true;
        assert!(state.home_edit(Mode::Code));
        assert!(!state.home_edit(Mode::Bots));
    }
}
