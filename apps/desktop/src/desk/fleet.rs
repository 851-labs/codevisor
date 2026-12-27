use super::{Desk, DeskEvent};
use crate::profile::sidebar::{Owner, projects::Fleet, workspaces::Offer};
use desktop_chat::OpenDocument;
use desktop_core::{
    Client, ConnectionId,
    navigation::{Machine, Pane, Session},
};
use desktop_icons::Symbol;
use gpui::{App, Context, Entity, WeakEntity, Window};
use std::rc::Rc;

#[derive(Clone, Default, PartialEq, Eq)]
pub(crate) struct SidebarSymbols(Rc<[MachineSymbol]>);

#[derive(PartialEq, Eq)]
struct MachineSymbol {
    owner: Owner,
    connection: Option<ConnectionId>,
    symbol: Symbol,
}

impl SidebarSymbols {
    pub(crate) fn new(fleet: &Fleet<'_>, offers: &[Offer]) -> Self {
        let live = fleet
            .online
            .iter()
            .filter_map(|(scope, (machine, client))| {
                let owner = scope.owner();
                let device = owner.device().or(fleet.access.local_device_id.as_deref())?;
                if machine.id != owner.server
                    || machine.machine_id.as_deref() != owner.instance()
                    || !client.matches_server(&owner.server, owner.instance(), Some(device))
                {
                    return None;
                }
                Self::resolve(fleet, owner, device, Some(client.connection_id()))
            });
        let saved = offers.iter().filter_map(|offer| {
            let owner = offer.owner();
            Self::resolve(fleet, owner, owner.device()?, None)
        });
        Self(live.chain(saved).collect())
    }

    fn resolve(
        fleet: &Fleet<'_>,
        owner: &Owner,
        device: &str,
        connection: Option<ConnectionId>,
    ) -> Option<MachineSymbol> {
        let labels = &fleet.access.labels;
        let label = labels.get(device)?;
        if label.server.as_deref().is_some_and(|id| id != owner.server)
            || labels.iter().any(|(other, label)| {
                other != device
                    && label
                        .server
                        .as_deref()
                        .is_some_and(|id| id.eq_ignore_ascii_case(&owner.server))
            })
        {
            return None;
        }
        let icon = match label.icon.as_deref()? {
            "cloud.fill" => "cloud",
            icon => icon,
        };
        Some(MachineSymbol {
            owner: owner.clone(),
            connection,
            symbol: desktop_icons::machine(Some(icon)),
        })
    }

    pub(super) fn symbol(&self, owner: &Owner, connection: Option<ConnectionId>) -> Symbol {
        self.0
            .iter()
            .find(|entry| entry.connection == connection && &entry.owner == owner)
            .map_or_else(|| desktop_icons::machine(None), |entry| entry.symbol)
    }
}

impl Desk {
    pub(crate) fn sidebar_symbols(&self) -> &SidebarSymbols {
        &self.sidebar_symbols
    }

    pub(crate) fn set_sidebar_symbols(&mut self, symbols: SidebarSymbols, cx: &mut Context<Self>) {
        if self.sidebar_symbols != symbols {
            self.sidebar_symbols = symbols;
            cx.notify();
        }
    }

    pub(super) fn machine_symbol(&self) -> Symbol {
        if self.verified_navigation().is_none() || !self.participates_in_fleet() {
            return desktop_icons::machine(None);
        }
        self.sidebar_symbols
            .symbol(&self.owner, Some(self.client.connection_id()))
    }
}

#[derive(Clone)]
pub(crate) enum PeerAction {
    Workspace(String),
    Pending(uuid::Uuid),
    RunnerChat(String),
    SandboxChat(Box<desktop_machines::SandboxGroup>),
    Sidebar(Box<super::sidebar::Request>),
    History(usize, super::history::Selection),
    Session(String),
    Bot(String),
    BotPage {
        source: ConnectionId,
        session: String,
    },
    Reveal(Box<desktop_core::navigation::Pane>),
    Sent(Box<Pane>),
    Projects(Option<String>),
    Inspector(desktop_inspector::InspectorEvent),
    Document {
        session: String,
        target: OpenDocument,
    },
    #[cfg(feature = "screen")]
    Desktop,
}

impl PeerAction {
    pub(crate) fn activates(&self) -> bool {
        match self {
            Self::Sidebar(request) => request.activates(),
            _ => true,
        }
    }

    pub(crate) fn available(&self, desk: &Desk, cx: &App) -> bool {
        match self {
            Self::Sidebar(request) => request.available(desk),
            Self::Pending(id) => desk.has_launch(*id) && !desk.loading && desk.offline.is_none(),
            Self::Workspace(id) => {
                !desk.loading
                    && desk.offline.is_none()
                    && desk
                        .nav
                        .workspace(id)
                        .is_some_and(|ws| !ws.is_archived && ws.server_id == desk.machine.id)
            }
            Self::RunnerChat(project) => desk.runner_project() == Some(project),
            Self::SandboxChat(profile) => desk.sandbox_owner(profile),
            Self::History(_, entry) => entry.available(desk, cx),
            _ => true,
        }
    }
}

#[derive(Clone)]
pub(crate) struct PeerTarget {
    pub connection: ConnectionId,
    pub action: PeerAction,
}

pub(super) struct Peer {
    pub connection: ConnectionId,
    pub machine: Machine,
    pub scope: String,
    pub desk: WeakEntity<Desk>,
    _updates: gpui::Subscription,
}

pub(super) enum PeerUpdate {
    Navigation,
    Activity,
    Machine,
    Sidebar,
    Bots,
    BotSections,
    LocalSettings,
    Harnesses,
    Subscriptions(Option<String>),
}

impl gpui::EventEmitter<PeerUpdate> for Desk {}

impl Peer {
    pub(super) fn subscribe(
        connection: ConnectionId,
        machine: &Machine,
        desk: &WeakEntity<Desk>,
        w: &mut Window,
        cx: &mut Context<Desk>,
    ) -> Option<Self> {
        let active = desk.upgrade()?;
        let updates = cx.subscribe_in(
            &active,
            w,
            move |this, origin, update: &PeerUpdate, w, cx| {
                if !this.recognizes_peer(connection, origin, cx) {
                    return;
                }
                match update {
                    PeerUpdate::Sidebar => {
                        if this.visible {
                            this.refresh_palette_activity(cx);
                            cx.notify();
                        }
                    }
                    PeerUpdate::Navigation | PeerUpdate::Machine | PeerUpdate::Activity => {
                        let activity_only = matches!(update, PeerUpdate::Activity);
                        if !activity_only {
                            let machine = origin.read(cx).machine.clone();
                            this.update_machine(connection, machine, w, cx);
                        }
                        if matches!(update, PeerUpdate::Machine) {
                            this.desktop_changed(connection, cx);
                            return;
                        }
                        this.refresh_agent_sources(w, cx);
                        if !this.visible {
                            return;
                        }
                        if !activity_only {
                            this.reconcile_guest_tabs(connection, w, cx);
                        }
                        this.refresh_palette_activity(cx);
                        if let Some(update) = origin.read(cx).bot_navigation.clone() {
                            this.bot_sidebar
                                .update(cx, |sidebar, cx| sidebar.apply_navigation(&update, cx));
                        }
                        if !activity_only
                            && w.is_window_active()
                            && !this.modal_open()
                            && this.current().is_some_and(|pane| {
                                pane.resource_server_id.as_deref()
                                    == Some(&origin.read(cx).machine.id)
                            })
                        {
                            this.read_current(cx);
                        }
                        cx.notify();
                    }
                    PeerUpdate::Bots => {
                        this.refresh_agent_sources(w, cx);
                        if this.visible {
                            this.configure_bots(cx);
                            this.bot_sidebar
                                .update(cx, |sidebar, cx| sidebar.refresh_machine(connection, cx));
                        }
                    }
                    PeerUpdate::BotSections => {
                        if this.visible {
                            this.bot_sidebar
                                .update(cx, |sidebar, cx| sidebar.refresh_sections(connection, cx));
                        }
                    }
                    PeerUpdate::Harnesses => this.refresh_models_on(connection, cx),
                    PeerUpdate::LocalSettings => {
                        if this
                            .routes
                            .local
                            .as_ref()
                            .is_some_and(|local| local.connection_id() == connection)
                            && let Some(view) = this.settings_pane()
                            && view.read(cx).current_tab() == desktop_settings::SettingsTab::Voice
                        {
                            view.update(cx, |pane, cx| pane.refresh(cx));
                        }
                    }
                    PeerUpdate::Subscriptions(id) => {
                        this.refresh_session_subscriptions(connection, id.as_deref(), cx)
                    }
                }
            },
        );
        Some(Self {
            connection,
            machine: machine.clone(),
            scope: active.read(cx).owner.pending_scope(),
            desk: desk.clone(),
            _updates: updates,
        })
    }
}

impl Desk {
    pub(super) fn desktop_changed(&self, connection: ConnectionId, cx: &mut Context<Self>) {
        #[cfg(feature = "screen")]
        if self.client.connection_id() == connection
            && let Some(details) = &self.inspector
        {
            details
                .view
                .update(cx, |view, cx| view.desktop_changed(&self.machine, cx));
        }
        if let Some(pane) = self.machines_view.as_ref().and_then(|pane| pane.upgrade())
            && pane.read(cx).settings_connection() == connection
        {
            pane.update(cx, |view, cx| view.refresh(cx));
        }
        cx.notify();
    }

    pub(super) fn update_machine(
        &mut self,
        connection: ConnectionId,
        machine: Machine,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let previous = if self.client.connection_id() == connection {
            &mut self.machine
        } else if let Some(peer) = self
            .peers
            .iter_mut()
            .find(|peer| peer.connection == connection)
        {
            &mut peer.machine
        } else {
            return;
        };
        let changed = previous.features != machine.features;
        *previous = machine;
        if !changed {
            return;
        }
        for view in self.views.values() {
            if let super::Content::Chat(_, chat) = view
                && chat.read(cx).connection_id() == connection
            {
                self.configure_chat(chat, w, cx);
            }
        }
        for launcher in self.launchers() {
            self.configure_launcher(launcher, w, cx);
        }
    }

    pub(super) fn peer(&self, connection: ConnectionId) -> Option<Entity<Desk>> {
        self.peers
            .iter()
            .find(|p| p.connection == connection)?
            .desk
            .upgrade()
    }

    pub(super) fn machine_for(&self, connection: ConnectionId) -> Option<&Machine> {
        if self.client.connection_id() == connection {
            return Some(&self.machine);
        }
        self.peers
            .iter()
            .find(|p| p.connection == connection)
            .map(|p| &p.machine)
    }

    pub(super) fn session_client(&self, server: Option<&str>) -> Option<Client> {
        let Some(server) = server.filter(|id| *id != self.machine.id) else {
            return Some(self.client.clone());
        };
        let client = self.routes.lookup(server)?;
        self.peer(client.connection_id()).map(|_| client)
    }

    pub(super) fn session_on(
        &self,
        connection: ConnectionId,
        id: &str,
        cx: &App,
    ) -> Option<(Client, Session)> {
        if connection == self.client.connection_id() {
            return Some((self.client.clone(), self.nav.session(id)?.clone()));
        }
        let peer = self.peer(connection)?;
        let owner = peer.read(cx);
        if owner.offline.is_some() || owner.client.connection_id() != connection {
            return None;
        }
        Some((owner.client.clone(), owner.nav.session(id)?.clone()))
    }

    pub(super) fn chat_owner(&self, pane: &Pane, cx: &App) -> Option<(Client, Session)> {
        let id = pane.session_id()?;
        let client = self.session_client(pane.resource_server_id.as_deref())?;
        self.session_on(client.connection_id(), id, cx)
    }

    pub(super) fn runner_project(&self) -> Option<&str> {
        if self.loading
            || self.offline.is_some()
            || !self.routes.approved(&self.machine.id, &self.client)
        {
            return None;
        }
        let device = self.client.runner_device()?;
        let project =
            desktop_core::navigation::Project::runner_checkout(&self.nav.projects, device).ok()?;
        Some(&project.id)
    }

    pub(super) fn send_to_peer(&self, target: PeerTarget, cx: &mut Context<Self>) {
        if self.peer(target.connection).is_some() {
            cx.emit(DeskEvent::Peer(target));
        }
    }

    pub(crate) fn recognizes_peer(
        &self,
        connection: ConnectionId,
        desk: &Entity<Desk>,
        cx: &App,
    ) -> bool {
        self.peer(connection).as_ref() == Some(desk)
            && desk.read(cx).client.connection_id() == connection
    }

    pub(crate) fn open_from_peer(
        &mut self,
        action: &PeerAction,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        match action {
            PeerAction::Pending(id) => self.select_launch(*id, window, cx),
            PeerAction::Workspace(id)
                if self.nav.workspace(id).is_some_and(|ws| !ws.is_archived) =>
            {
                self.pick_workspace(id, window, cx);
            }
            PeerAction::Workspace(_) => {
                self.notice = Some("This workspace is no longer available.".into());
                cx.notify();
            }
            PeerAction::SandboxChat(profile) => self.open_sandbox_chat(profile, window, cx),
            PeerAction::RunnerChat(id) => {
                if self.runner_project() == Some(id)
                    && let Err(message) = self.new_project_chat(id, window, cx)
                {
                    self.notice = Some(message.into());
                    cx.notify();
                }
            }
            PeerAction::BotPage { source, session } => {
                if !self.route_bot_page(*source, session, window, cx) {
                    self.notice = Some("The bot or its agent is no longer available.".into());
                    cx.notify();
                }
            }
            PeerAction::Sidebar(request) => request.run(self, window, cx),
            PeerAction::History(index, entry) => self.reopen_history(*index, entry, window, cx),
            PeerAction::Session(id) => self.pick_session(id, window, cx),
            PeerAction::Bot(id) => self.select_bot(id, window, cx),
            PeerAction::Sent(pane) => self.reveal_sent(pane, window, cx),
            PeerAction::Projects(project) => self.manage_projects(project.as_deref(), window, cx),
            PeerAction::Inspector(event) => self.inspect_event(event, window, cx),
            PeerAction::Reveal(pane) => {
                if pane.session_id().is_some()
                    && self
                        .session_client(pane.resource_server_id.as_deref())
                        .is_some()
                {
                    self.reveal_pane(pane, None, window, cx);
                }
            }
            PeerAction::Document { session, target } => {
                if let Some(pane) = self
                    .nav
                    .panes
                    .iter()
                    .find(|pane| {
                        pane.session_id() == Some(session)
                            && pane
                                .resource_server_id
                                .as_ref()
                                .is_none_or(|id| *id == self.machine.id)
                            && self
                                .nav
                                .workspace(&pane.workspace_id)
                                .is_some_and(|ws| !ws.is_archived)
                    })
                    .cloned()
                {
                    self.reveal_pane(&pane, None, window, cx);
                    self.open_chat_document(session, target, window, cx);
                } else {
                    self.preview_owned_document(session, target, window, cx);
                }
            }
            #[cfg(feature = "screen")]
            PeerAction::Desktop => self.open_desktop(window, cx),
        }
    }
}
