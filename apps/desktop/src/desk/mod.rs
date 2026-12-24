use desktop_notifications::{ChatAttentionEvent, ChatAttentionKind, ChatNotificationManager};
mod archive_selection;
mod archived;
mod attention;
mod blank;
mod bots;
mod browser;
mod chats;
mod children;
mod commands;
mod control;
mod documents;
mod fleet;
mod floating;
pub(crate) mod history;
mod inspect;
pub(crate) use inspect::FileSource;
mod launch;
pub(crate) mod menu;
mod metadata;
mod panels;
mod panes;
mod pending;
mod popup;
mod preferences;
mod remote;
mod rename;
pub(crate) mod settings;
pub(crate) use commands::Command;
#[cfg(feature = "screen")]
mod screen;
mod secondary;
mod selection;
mod sidebar;
mod subagents;
mod view;
mod workspace;

use crate::{
    launch::{LaunchEvent, Launcher},
    layout::{Direction, Layout},
    overlay::Overlay,
    profile::{Profile, ServerState},
};
use desktop_core::{
    Client,
    navigation::{Machine, Navigation, Pane, Workspace},
    sync::{self, Update},
};
use gpui::{Context, Entity, EventEmitter, FocusHandle, Task, Window, prelude::*};
use panes::Content;
use std::collections::HashMap;
use tokio::sync::mpsc;

pub enum DeskEvent {
    Account,
    FeaturesChanged,
    SandboxProfilesChanged,
    ToggleDebug,
    OtherServer,
    CloseWindow,
    LaunchConnection {
        device: String,
        sandbox: Option<String>,
    },
    BotGuest {
        device: String,
        sandbox: String,
        refresh: bool,
    },
    IdentityMismatch,
    Peer(fleet::PeerTarget),
    Settings(settings::Request),
    Reconnected,
    SetupChanged,
}

pub(crate) struct Connection {
    pub client: Client,
    pub machine: Machine,
    pub route: crate::profile::sidebar::Route,
}

pub struct Desk {
    owner: crate::profile::sidebar::Owner,
    installation: String,
    #[cfg(feature = "voice")]
    calls: Entity<desktop_voice::VoiceCallCenter>,
    features: Entity<desktop_settings::FeatureFlags>,
    debug_visible: bool,
    notifications: ChatNotificationManager,
    client: Client,
    profile: Entity<Profile>,
    machine: Machine,
    files: Option<desktop_inspector::InspectorProfile>,
    documents: documents::Queue,
    browser: desktop_browser::BrowserProfile,
    browser_tabs: browser::Tabs,
    metadata: metadata::Writes,
    nav: Navigation,
    state: ServerState,
    replica: Option<preferences::Replica>,
    panels: panels::Panels,
    sections: sidebar::SectionState,
    sidebar_git: sidebar::GitState,
    manual_unread: Option<attention::ManualUnread>,
    focus: FocusHandle,
    home: Entity<Launcher>,
    launches: pending::Launches,
    project_picker: Option<gpui::WeakEntity<desktop_projects::ProjectPicker>>,
    archived_chat: Option<archived::Archive>,
    views: HashMap<String, Content>,
    children: children::Children,
    live_titles: HashMap<String, String>,
    overlay: Option<Overlay>,
    closed: Vec<workspace::ClosedPane>,
    checking_close: bool,
    pub(crate) history: history::WindowHistory,
    offline: Option<String>,
    notice: Option<String>,
    reload: mpsc::Sender<()>,
    visible: bool,
    account_visible: bool,
    plugin_sign_in: Option<(String, desktop_chat::PluginCloudSignInRequested)>,
    context_menu: Option<gpui::EntityId>,
    split_drop: Option<(String, Direction)>,
    floats: floating::Positioning,
    control_task: Option<Task<()>>,
    _feed: Task<()>,
    routes: crate::shell::Routes,
    sandbox_group: Option<desktop_machines::SandboxGroup>,
    pending_destination: Option<desktop_machines::RemoteDestination>,
    peers: Vec<fleet::Peer>,
    host_fetch: Option<Task<()>>,
    updates: desktop_settings::UpdateSummary,
    update_fetch: Option<Task<()>>,
    sent_sessions: std::collections::HashSet<String>,
    pending_session: Option<Task<()>>,
    pending_tool: Option<(String, String)>,
    pending: Option<Open>,
    loading: bool,
    selection: selection::Selection,
    bots: Option<bots::Bots>,
    bot_sidebar: Entity<desktop_bots::BotSidebar>,
    bot_navigation: Option<desktop_bots::BotNavigation>,
    bot_sandboxes: bots::SandboxService,
    bot_pages: bots::Pages,
    inspector: Option<inspect::Details>,
    transcripts: bots::Transcripts,
    #[cfg(feature = "screen")]
    desktop_window: Option<screen::DesktopWindow>,
    cloud: Option<desktop_machines::CloudSession>,
    account_session: Option<desktop_settings::CloudSession>,
    settings_view: Option<gpui::WeakEntity<desktop_settings::SettingsPane>>,
    machines_view: Option<gpui::WeakEntity<desktop_machines::MachinesPane>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Destination {
    workspace: String,
    pane: String,
}

struct Open {
    expected: Pane,
    split: Option<(String, Direction)>,
}

impl Open {
    fn matches(&self, pane: &Pane) -> bool {
        let expected = &self.expected;
        pane.id == expected.id
            && pane.workspace_id == expected.workspace_id
            && pane.provider_id == expected.provider_id
            && pane.pane_type == expected.pane_type
            && pane.resource_kind == expected.resource_kind
            && pane.resource_id == expected.resource_id
            && pane.resource_server_id == expected.resource_server_id
            && pane.checkout_id == expected.checkout_id
    }
}

impl EventEmitter<DeskEvent> for Desk {}

impl Desk {
    pub fn new(
        connection: Connection,
        profile: Entity<Profile>,
        notifications: ChatNotificationManager,
        #[cfg(feature = "voice")] calls: Entity<desktop_voice::VoiceCallCenter>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        #[cfg(feature = "voice")]
        cx.observe(&calls, |_, _, cx| cx.notify()).detach();
        let Connection {
            client,
            machine,
            route,
        } = connection;
        let owner = crate::profile::sidebar::Owner::for_connection(&machine, &client, route);
        let scope = client.machine_scope(&machine);
        if scope.is_some() {
            desktop_transcript::register_verified_connection(&client, cx);
        }
        let dir = &profile.read(cx).dir;
        let directory = profile.read(cx).directory.clone();
        let installation = owner.installation_key();
        let current = profile.read(cx);
        current
            .drafts
            .adopt_chats(&owner, scope.as_deref(), &current.preferences);
        let files = desktop_inspector::InspectorProfile::for_owner(
            dir,
            &installation,
            &owner.draft_key(),
            move || directory.checked().is_ok(),
        )
        .ok();
        let browser = desktop_browser::BrowserProfile::new(dir, &installation);
        cx.on_release(|desk, _| {
            if let Some(files) = &desk.files
                && let Err(error) = files.shutdown()
            {
                eprintln!("Cannot finish saving editor drafts. {error}");
            }
        })
        .detach();
        let state = owner.server_state(&profile.read(cx).preferences);
        cx.observe_window_bounds(window, Self::resize_window)
            .detach();
        cx.observe_window_activation(window, |desk, w, cx| {
            if desk.visible && w.is_window_active() {
                cx.notify();
            }
            if desk.visible && w.is_window_active() && desk.overlay.is_none() {
                desk.read_current(cx);
            }
        })
        .detach();
        let sync::Feed {
            reload,
            mut updates,
        } = sync::subscribe(client.clone(), &machine);
        let feed = cx.spawn_in(window, async move |weak, cx| {
            while let Some(update) = updates.recv().await {
                let alive = cx.update(|window, cx| {
                    weak.update(cx, |desk, cx| desk.receive(update, window, cx))
                });
                if !matches!(alive, Ok(Ok(()))) {
                    break;
                }
            }
        });
        let features = cx
            .new(|_| desktop_settings::FeatureFlags::new(client.clone(), cfg!(feature = "voice")));
        cx.observe(&features, |desk, features, cx| {
            if let Some(inspector) = &desk.inspector {
                let enabled = features.read(cx).developer_mode();
                inspector.view.update(cx, |inspector, cx| {
                    inspector.set_developer_mode(enabled, cx)
                });
            }
            if !features.read(cx).developer_mode() {
                desk.transcripts.clear();
            }
            cx.emit(DeskEvent::FeaturesChanged);
            cx.notify();
        })
        .detach();
        let bot_sidebar = Self::bot_sidebar(&client, &machine, &profile, window, cx);
        Self {
            notifications,
            #[cfg(feature = "voice")]
            calls,
            features,
            debug_visible: false,
            project_picker: None,
            launches: pending::Launches::restore(&owner, &profile.read(cx).drafts),
            home: Self::launcher(client.clone(), &owner, &profile, &state, None, window, cx),
            owner,
            installation,
            replica: preferences::Replica::start(&client, &state, &profile, cx),
            client,
            profile,
            machine,
            files,
            documents: Default::default(),
            browser_tabs: browser::Tabs::new(&browser, cx),
            metadata: metadata::Writes::default(),
            browser,
            state,
            panels: panels::Panels::new(window.viewport_size().width.into()),
            focus: cx.focus_handle(),
            nav: Navigation::default(),
            sections: sidebar::SectionState::default(),
            sidebar_git: sidebar::GitState::default(),
            manual_unread: None,
            archived_chat: None,
            views: HashMap::new(),
            children: Default::default(),
            live_titles: HashMap::new(),
            overlay: None,
            closed: Vec::new(),
            checking_close: false,
            history: history::WindowHistory::default(),
            offline: None,
            notice: None,
            reload,
            visible: false,
            control_task: None,
            account_visible: false,
            plugin_sign_in: None,
            context_menu: None,
            split_drop: None,
            floats: Default::default(),
            _feed: feed,
            routes: Default::default(),
            sandbox_group: None,
            pending_destination: None,
            peers: Vec::new(),
            host_fetch: None,
            updates: Default::default(),
            update_fetch: None,
            sent_sessions: Default::default(),
            pending_session: None,
            pending_tool: None,
            pending: None,
            loading: true,
            selection: Default::default(),
            bots: None,
            bot_sidebar,
            bot_navigation: None,
            bot_sandboxes: bots::SandboxService::new(window, cx),
            bot_pages: Default::default(),
            inspector: None,
            transcripts: Default::default(),
            #[cfg(feature = "screen")]
            desktop_window: None,
            settings_view: None,
            machines_view: None,
            cloud: None,
            account_session: None,
        }
    }

    fn save(&self, cx: &mut Context<Self>) {
        self.profile.update(cx, |profile, _| {
            profile
                .preferences
                .servers
                .insert(self.owner.state_key(), self.state.clone());
            profile.save();
        });
    }

    fn reveal_sent(&mut self, pane: &Pane, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(session) = pane.session_id() {
            self.sent_sessions.insert(session.to_owned());
        }
        self.state.sidebar = true;
        self.reveal_pane(pane, None, window, cx);
    }

    fn remember_model(&mut self, key: (String, String), cx: &mut Context<Self>) {
        self.state.preferred_model = Some(key);
        self.apply_bot_options(cx);
        self.save(cx);
    }

    fn receive(&mut self, update: Update, window: &mut Window, cx: &mut Context<Self>) {
        let previous = self.destination();
        let first = self.loading;
        let selection;
        match update {
            Update::IdentityMismatch => {
                desktop_transcript::retire_transcripts(Some(self.client.connection_id()), cx);
                self.transcripts.clear();
                #[cfg(feature = "screen")]
                {
                    self.desktop_window = None;
                }
                cx.emit(DeskEvent::IdentityMismatch);
                return;
            }
            Update::Offline(error) => {
                self.bot_navigation = None;
                self.offline = Some(error);
                cx.emit(fleet::PeerUpdate::Sidebar);
                self.refresh_agent_sources(window, cx);
                self.configure_bots(cx);
                self.sync_bot_outboxes(cx);
                cx.emit(fleet::PeerUpdate::Bots);
                self.transcripts.clear();
                #[cfg(feature = "screen")]
                {
                    self.desktop_window = None;
                }
                cx.notify();
                return;
            }
            Update::Snapshot(machine, nav) => {
                let features_changed = machine.features != self.machine.features;
                self.machine = machine;
                if features_changed {
                    for content in self.views.values() {
                        if let Content::Chat(_, chat) = content {
                            self.configure_chat(chat, window, cx);
                        }
                    }
                }
                if first || self.offline.is_some() {
                    self.refresh_updates(cx);
                    self.refresh_features(cx);
                }
                if self.offline.take().is_some() {
                    cx.emit(DeskEvent::SandboxProfilesChanged);
                    self.configure_bots(cx);
                    cx.emit(fleet::PeerUpdate::Bots);
                    if !self.client.is_remote() {
                        cx.emit(DeskEvent::Reconnected);
                    }
                }
                self.loading = false;
                selection = self.archive_selection(cx);
                self.nav = *nav;
                self.publish_bot_navigation(cx);
                self.inspector_activity(cx);
                self.refresh_sections(cx);
                self.refresh_preferences(cx);
            }
            Update::Delta(delta) => {
                for session in delta.sessions() {
                    let Some(kind) =
                        attention(&session.sidebar_state).filter(|_| !session.is_archived)
                    else {
                        if self
                            .nav
                            .session(&session.id)
                            .is_some_and(|old| attention(&old.sidebar_state).is_some())
                        {
                            self.notifications
                                .clear_notifications(&self.machine.id, &session.id);
                        }
                        continue;
                    };
                    if self.nav.session(&session.id).is_some_and(|old| {
                        old.latest_attention_sequence == session.latest_attention_sequence
                            && old.sidebar_state == session.sidebar_state
                    }) {
                        continue;
                    }
                    if crate::shell::tray::active(cx)
                        || self.visible
                            && window.is_window_active()
                            && self.current().is_some_and(|pane| {
                                pane.session_id() == Some(&session.id)
                                    && pane
                                        .resource_server_id
                                        .as_ref()
                                        .is_none_or(|id| *id == self.machine.id)
                            })
                    {
                        continue;
                    }
                    self.notifications.deliver(
                        ChatAttentionEvent {
                            session_id: session.id.clone(),
                            server_id: self.machine.id.clone(),
                            session_title: session.title.clone(),
                            kind,
                            bot_message: None,
                        },
                        self.profile
                            .read(cx)
                            .preferences
                            .settings
                            .notification_delivery(),
                        window.is_window_active(),
                    );
                }
                selection = if self
                    .state
                    .selected
                    .as_deref()
                    .is_some_and(|id| delta.archives_workspace(id))
                {
                    self.archive_selection(cx)
                } else {
                    archive_selection::ArchiveSelection::Inactive
                };
                if let Some(id) = self.state.selected.as_deref()
                    && delta.sessions().iter().any(|s| {
                        s.workspace_id.as_deref() == Some(id)
                            || self
                                .nav
                                .panes_for(id)
                                .any(|pane| pane.session_id() == Some(s.id.as_str()))
                    })
                {
                    self.inspector_activity(cx);
                }
                let refresh_bots = delta.affects_bot_navigation();
                self.nav.apply(*delta);
                if refresh_bots {
                    self.publish_bot_navigation(cx);
                }
            }
            Update::Availability { channel, available } => {
                let alpha = self
                    .profile
                    .read(cx)
                    .preferences
                    .settings
                    .alpha_updates_enabled;
                if channel == if alpha { "alpha" } else { "stable" } {
                    self.updates.server = available;
                    cx.notify();
                }
                return;
            }
            Update::UpdateRun => {
                self.refresh_updates(cx);
                return;
            }
            Update::Catalog => {
                self.refresh_updates(cx);
                for launcher in self.launchers() {
                    launcher.update(cx, |view, cx| view.reload(cx));
                }
                return;
            }
            Update::SandboxProfiles => {
                cx.emit(DeskEvent::SandboxProfilesChanged);
                return;
            }
            Update::FeatureFlags => {
                self.refresh_features(cx);
                return;
            }
            Update::FirstRun => {
                if self.visible && !self.client.is_remote() {
                    cx.emit(DeskEvent::SetupChanged);
                }
                return;
            }
            Update::Mcp { .. } => {
                for content in self.views.values() {
                    if let Content::Blank(view) = content {
                        view.update(cx, |blank, cx| {
                            blank.refresh_plugins(self.client.clone(), cx)
                        });
                    }
                }
                self.refresh_plugin_settings(cx);
                return;
            }
            Update::PluginSubscriptions { session_id } => {
                self.refresh_plugin_settings(cx);
                self.refresh_session_subscriptions(
                    self.client.connection_id(),
                    session_id.as_deref(),
                    cx,
                );
                cx.emit(fleet::PeerUpdate::Subscriptions(session_id));
                return;
            }
            Update::BotSections => {
                self.bot_sidebar.update(cx, |sidebar, cx| {
                    sidebar.refresh_sections(self.client.connection_id(), cx)
                });
                cx.emit(fleet::PeerUpdate::BotSections);
                return;
            }
            Update::WorkspaceSections => {
                self.refresh_sections(cx);
                return;
            }
            Update::Preferences => {
                self.refresh_preferences(cx);
                return;
            }
            Update::Settings | Update::LegacySettings => {
                if !self.client.is_remote() {
                    cx.emit(fleet::PeerUpdate::LocalSettings);
                }
                if matches!(update, Update::LegacySettings) {
                    self.refresh_bots(cx);
                    self.refresh_sections(cx);
                    self.refresh_preferences(cx);
                }
                if let Some(view) = self.settings_pane() {
                    view.update(cx, |pane, cx| pane.refresh(cx));
                }
                return;
            }
            Update::Bots => {
                self.refresh_bots(cx);
                return;
            }
        }
        self.reconcile(window, cx);
        self.sync_bot_outboxes(cx);
        let moved = self.reconcile_archive(selection, cx);
        cx.emit(fleet::PeerUpdate::Navigation);
        let opened = self.finish_open();
        let changed = moved || previous != self.destination();
        self.show(first || opened || changed, window, cx);
        if opened || changed {
            self.save(cx);
        }
        if !self.loading
            && let Some(destination) = self.pending_destination.take()
        {
            self.open_destination(destination, window, cx);
        }
    }

    fn refresh_plugin_settings(&self, cx: &mut Context<Self>) {
        if let Some(view) = self.settings_pane()
            && view.read(cx).current_tab() == desktop_settings::SettingsTab::Plugins
        {
            view.update(cx, |pane, cx| pane.refresh(cx));
        }
    }

    fn reconcile(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.transcripts.retain(&self.machine.id, &self.nav);
        self.sync_agent_pages(cx);
        self.state.runner_tabs.project(&self.client, &mut self.nav);
        crate::layout::LocalTab::project(&mut self.state.local_tabs, &mut self.nav);
        if let Some(id) = self.state.selected.as_ref()
            && self.nav.workspace(id).is_none()
        {
            self.state.selected = None;
        }
        let archived = self
            .nav
            .workspaces
            .iter()
            .filter(|ws| ws.is_archived)
            .map(|ws| ws.id.as_str())
            .collect::<std::collections::HashSet<_>>();
        self.sent_sessions.retain(|session| {
            self.nav
                .session(session)
                .is_none_or(|s| s.agent_session_id.as_deref().is_none_or(str::is_empty))
        });
        self.views.retain(|id, content| {
            let pane = self
                .bot_pages
                .pane(id)
                .or_else(|| self.nav.pane(id))
                .filter(|pane| !archived.contains(pane.workspace_id.as_str()));
            if let Content::New(launcher) = content {
                let local = pane.filter(|p| {
                    p.resource_server_id
                        .as_ref()
                        .is_none_or(|id| *id == self.machine.id)
                });
                let started =
                    local.is_some_and(|pane| chats::started(&self.nav, &self.machine.id, pane));
                return launcher.update(cx, |view, cx| {
                    if !view.reconcile_pane(local, cx) {
                        return false;
                    }
                    if let Some(pane) = local
                        && let Some(session) = pane.session_id().and_then(|id| self.nav.session(id))
                    {
                        view.check_prepared(pane, session, window, cx);
                    }
                    !started || view.retain_on_start(cx)
                });
            }
            let connection = match content {
                Content::Chat(_, chat) => Some(chat.read(cx).connection_id()),
                Content::Subagent(_, connection, _) => Some(*connection),
                _ => None,
            };
            if let (Some(connection), Some(pane)) = (connection, pane) {
                let destination = self.routes.resource_client(
                    &self.machine.id,
                    &self.client,
                    pane.resource_server_id.as_deref(),
                );
                if destination.is_none_or(|client| client.connection_id() != connection) {
                    return false;
                }
            }
            pane.is_some_and(|pane| {
                if let Content::File(previous, file) = content {
                    let Some(root) = self
                        .nav
                        .workspace(&pane.workspace_id)
                        .and_then(|workspace| self.nav.directory(workspace, Some(pane)))
                    else {
                        return false;
                    };
                    if !file.read(cx).in_directory(root) {
                        return false;
                    }
                    if let Some(path) = documents::retarget(previous, pane)
                        && file.update(cx, |file, cx| file.navigate(path, window, cx))
                    {
                        *previous = pane.clone();
                    }
                }
                content.matches(pane)
            })
        });
        self.state.previews.retain(|ws, preview| {
            preview.matches(&self.nav, ws) && !archived.contains(ws.as_str())
        });
        self.state.plugin_owners.retain(|id, _| {
            self.nav
                .pane(id)
                .is_some_and(|p| p.provider_id == "plugin-app")
        });
        self.live_titles.retain(|id, _| self.views.contains_key(id));
        self.browser_tabs.retain(&self.views);
        self.metadata.retain(&self.views);
        #[cfg(feature = "screen")]
        self.apply_screen_metadata(cx);
        let workspaces: HashMap<_, _> = self
            .nav
            .workspaces
            .iter()
            .map(|ws| (ws.id.as_str(), ws))
            .collect();
        let mut panes = HashMap::<&str, Vec<&str>>::new();
        for pane in &self.nav.panes {
            let tabs = panes.entry(&pane.workspace_id).or_default();
            if workspaces
                .get(pane.workspace_id.as_str())
                .is_some_and(|ws| workspace::is_primary(ws, pane))
            {
                tabs.insert(0, &pane.id);
            } else {
                tabs.push(&pane.id);
            }
        }
        self.state
            .layouts
            .retain(|id, _| panes.contains_key(id.as_str()));
        for (id, ids) in panes {
            let layout = self.state.layouts.entry(id.into()).or_default();
            if let Some(ws) = workspaces.get(id)
                && self
                    .nav
                    .project(&ws.project_id)
                    .is_some_and(|project| project.is_bot)
            {
                let main = ids.first().copied().filter(|pane| {
                    self.nav
                        .pane(pane)
                        .is_some_and(|pane| workspace::is_primary(ws, pane))
                });
                layout.reconcile_bot(ids, main);
            } else {
                layout.reconcile(ids);
            }
        }
        self.prune_previews();
    }

    fn finish_open(&mut self) -> bool {
        let Some(open) = self.pending.as_ref() else {
            return false;
        };
        let Some(pane) = self.nav.pane(&open.expected.id) else {
            return false;
        };
        let Some(ws) = self.nav.workspace(&open.expected.workspace_id) else {
            return false;
        };
        if pane.revision < open.expected.revision {
            return false;
        }
        if !open.matches(pane) {
            self.pending = None;
            self.pending_tool = None;
            self.notice = Some("The tab changed before it could be opened.".into());
            return false;
        }
        let Some(Open { expected, split }) = self.pending.take() else {
            return false;
        };
        let split = split.filter(|(anchor, direction)| {
            let size = if self
                .nav
                .project(&ws.project_id)
                .is_some_and(|project| project.is_bot)
            {
                self.pane_size_before_open(anchor, &expected.id)
            } else {
                self.pane_size(anchor)
            };
            !ws.is_archived
                && self.state.selected.as_ref() == Some(&expected.workspace_id)
                && size.is_some_and(|size| direction.can_split(size))
        });
        self.cancel_selection();
        self.clear_launch_selection();
        self.state.selected = Some(expected.workspace_id.clone());
        let layout = self.state.layouts.entry(expected.workspace_id).or_default();
        if let Some((anchor, direction)) = split {
            layout.group(&expected.id, &anchor, direction);
        }
        layout.select(&expected.id);
        true
    }

    fn reveal_pane(
        &mut self,
        pane: &Pane,
        split: Option<(String, Direction)>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.pending_session = None;
        self.pending = Some(Open {
            expected: pane.clone(),
            split,
        });
        if self.nav.pane(&pane.id) == Some(pane) && self.finish_open() {
            self.show(true, window, cx);
            self.save(cx);
        } else {
            self.refresh();
        }
    }

    pub fn refresh(&self) {
        let _ = self.reload.try_send(());
    }

    fn workspace(&self) -> Option<&Workspace> {
        self.nav.workspace(self.state.selected.as_ref()?)
    }

    fn layout(&self) -> Option<&Layout> {
        let id = self.state.selected.as_ref()?;
        self.bot_pages
            .layout(id)
            .or_else(|| self.state.layouts.get(id))
    }

    fn pane_title<'a>(&'a self, pane: &'a Pane) -> &'a str {
        if let Some(agent) = self.bot_pages.pane(&pane.id) {
            return &agent.title;
        }
        self.live_titles
            .get(&pane.id)
            .map(String::as_str)
            .or_else(|| self.browser_tabs.labels.title(pane))
            .unwrap_or_else(|| self.nav.pane_title(pane))
    }

    fn current(&self) -> Option<&Pane> {
        self.displayed_pane(&self.layout()?.focus)
    }

    fn destination(&self) -> Option<Destination> {
        Some(Destination {
            workspace: self.state.selected.clone()?,
            pane: self.layout()?.focus.clone(),
        })
    }

    fn navigate(
        &mut self,
        target: Option<Destination>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.cancel_selection();
        self.select_destination(target, window, cx);
    }

    fn select_destination(
        &mut self,
        target: Option<Destination>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if let Some(ref dest) = target
            && self.visible
            && let Some((owner, id)) = self.pending_at(&dest.workspace, None, cx)
            && (dest.pane.is_empty()
                || self.nav.pane(&dest.pane).is_some_and(|pane| {
                    self.nav
                        .workspace(&dest.workspace)
                        .is_some_and(|ws| workspace::is_primary(ws, pane))
                }))
        {
            self.open_pending(owner, id, window, cx);
            return;
        }
        self.set_navigation(target, None, window, cx);
    }

    fn set_navigation(
        &mut self,
        target: Option<Destination>,
        launch: Option<uuid::Uuid>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.launches.selected = launch;
        self.pending = None;
        self.pending_session = None;
        self.pending_tool = None;
        self.overlay = None;
        self.notice = None;
        self.panels.drawer = None;
        self.state.selected = target.map(|target| {
            if !target.pane.is_empty() {
                self.state
                    .layouts
                    .entry(target.workspace.clone())
                    .or_default()
                    .select(&target.pane);
            }
            target.workspace
        });
        self.show(true, window, cx);
        self.save(cx);
    }

    fn pick_workspace(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        let pane = self
            .state
            .layouts
            .get(id)
            .map(|layout| layout.focus.clone())
            .unwrap_or_default();
        self.navigate(
            Some(Destination {
                workspace: id.into(),
                pane,
            }),
            window,
            cx,
        );
    }

    pub fn setup_launcher(&self) -> Entity<Launcher> {
        self.home.clone()
    }

    pub fn get_started(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.perform(commands::Command::NewChat, w, cx);
    }

    pub fn set_account_visible(&mut self, visible: bool, cx: &mut Context<Self>) {
        self.account_visible = visible;
        if !visible {
            self.plugin_sign_in = None;
        }
        cx.notify();
    }

    fn modal_open(&self) -> bool {
        self.account_visible
            || self.overlay.is_some()
            || self
                .inspector
                .as_ref()
                .is_some_and(|details| details.lightbox)
    }

    pub fn set_visible(&mut self, visible: bool, w: &mut Window, cx: &mut Context<Self>) {
        self.visible = visible;
        self.sync_sidebar_git(cx);
        self.configure_bots(cx);
        if !visible {
            self.manual_unread = None;
            self.cancel_selection();
            self.plugin_sign_in = None;
            self.control_task = None;
            self.pending_session = None;
            for content in self.views.values() {
                content.set_visible(false, cx);
            }
            return;
        }
        self.control_task = self.control(w, cx);
        if !self.loading {
            self.show(true, w, cx);
        }
    }
    pub fn reset_local(&mut self) {
        self.sidebar_git = sidebar::GitState::default();
        if let Some(files) = self.files.take()
            && let Err(error) = files.reset_local()
        {
            eprintln!("Could not remove local editor drafts. {error}");
        }
    }

    pub(crate) fn set_debug_visible(&mut self, visible: bool, cx: &mut Context<Self>) {
        if self.debug_visible != visible {
            self.debug_visible = visible;
            cx.notify();
        }
    }

    pub(crate) fn owner(&self) -> &crate::profile::sidebar::Owner {
        &self.owner
    }

    pub fn machine(&self) -> &Machine {
        &self.machine
    }

    pub fn machine_id(&self) -> &str {
        &self.machine.id
    }

    pub fn can_present_setup(&self) -> bool {
        self.overlay.is_none() && self.visible && !self.client.is_remote()
    }

    fn dismiss_overlay(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.dismiss(window, cx);
    }

    fn dismiss(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.overlay = None;
        self.focus_current(window, cx);
        cx.notify();
    }
}

fn attention(state: &str) -> Option<ChatAttentionKind> {
    match state {
        "unread" => Some(ChatAttentionKind::Finished),
        "waitingForUser" | "errored" => Some(ChatAttentionKind::ActionRequired),
        _ => None,
    }
}
