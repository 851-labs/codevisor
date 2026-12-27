use desktop_notifications::ChatNotificationManager;
mod archive_selection;
mod archived;
mod attention;
pub(crate) use attention::Announcement;
mod blank;
mod bots;
mod browser;
mod chats;
mod children;
mod commands;
mod control;
mod documents;
mod fleet;
pub(crate) use fleet::SidebarSymbols;
mod floating;
#[cfg(all(
    debug_assertions,
    feature = "ui-frames",
    any(target_os = "macos", target_os = "linux")
))]
mod frame;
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
mod reconcile;
mod recovery;
pub(crate) use recovery::{InterruptedChat, ReconnectMessage};
mod remote;
mod rename;
mod runner;
pub(crate) use runner::{RunnerChat, RunnerChatState};
pub(crate) mod settings;
pub(crate) use commands::{Command, application_palette};
#[cfg(feature = "screen")]
mod screen;
mod secondary;
mod selection;
pub(crate) use selection::Restore;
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
    SandboxRecordsChanged,
    CheckCloudArchives,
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
    RestoreIssue {
        name: String,
        message: String,
    },
    RunnerArchived(desktop_core::ConnectionId),
    Peer(fleet::PeerTarget),
    ReconnectWorkspace(crate::profile::sidebar::workspaces::Request),
    Settings(settings::Request),
    Reconnected,
    SetupChanged,
}

pub(crate) struct Connection {
    pub client: Client,
    pub machine: Machine,
    pub owner: crate::profile::sidebar::Owner,
    pub previews: Option<std::rc::Rc<dyn desktop_transcript::PreviewStorage>>,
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
    archives: workspace::Archives,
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
    resetting_tab: Option<workspace::Reset>,
    pub(crate) history: history::WindowHistory,
    offline: Option<String>,
    notice: Option<String>,
    reload: mpsc::Sender<()>,
    visible: bool,
    account_visible: bool,
    plugin_sign_in: Option<(String, desktop_chat::PluginCloudSignInRequested)>,
    context_menu: Option<gpui::EntityId>,
    split_drop: Option<crate::layout::SplitDrop>,
    floats: floating::Positioning,
    control_task: Option<Task<()>>,
    _feed: Task<()>,
    routes: crate::shell::Routes,
    sandbox_group: Option<desktop_machines::SandboxGroup>,
    sandbox_suspended: bool,
    cloud_archives: std::rc::Rc<[desktop_machines::CloudArchive]>,
    workspace_offers: std::rc::Rc<[crate::profile::sidebar::workspaces::Offer]>,
    sidebar_symbols: SidebarSymbols,
    pending_destination: Option<desktop_machines::RemoteDestination>,
    peers: Vec<fleet::Peer>,
    host_fetch: Option<Task<()>>,
    updates: desktop_settings::UpdateSummary,
    update_fetch: Option<Task<()>>,
    sent_sessions: std::collections::HashSet<String>,
    pending_session: Option<Task<()>>,
    returning_message: Option<ReconnectMessage>,
    pending_tool: Option<(String, String)>,
    pending: Option<Open>,
    open_focus: workspace::OpenFocus,
    opening_tabs: blank::Openings,
    loading: bool,
    selection: selection::Selection,
    bots: Option<bots::Bots>,
    bot_sidebar: Entity<desktop_bots::BotSidebar>,
    bot_navigation: Option<desktop_bots::BotNavigation>,
    bot_sandboxes: bots::SandboxService,
    bot_pages: bots::Pages,
    inspector: Option<inspect::Details>,
    hidden_files: Option<inspect::HiddenFiles>,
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

pub(crate) struct ProjectUpdate;
impl EventEmitter<ProjectUpdate> for Desk {}

pub(crate) struct WorkspaceIndexUpdate;
impl EventEmitter<WorkspaceIndexUpdate> for Desk {}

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
            owner,
            previews,
        } = connection;
        let scope = client.machine_scope(&machine);
        if scope.is_some() {
            desktop_transcript::register_verified_connection(&client, previews, cx);
            desktop_chat::model_picker::Catalog::register(&client, cx);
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
        let mut state = owner.server_state(&profile.read(cx).preferences);
        cx.observe_window_bounds(window, Self::resize_window)
            .detach();
        cx.on_focus_lost(window, Self::recover_keyboard_focus)
            .detach();
        cx.observe_window_activation(window, |desk, w, cx| {
            if desk.visible && w.is_window_active() {
                cx.notify();
            }
            if desk.visible && w.is_window_active() && !desk.modal_open() {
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
            archives: workspace::Archives::default(),
            project_picker: None,
            launches: pending::Launches::restore(&owner, &profile.read(cx).drafts),
            home: Self::launcher(client.clone(), &owner, &profile, &state, None, window, cx),
            owner,
            installation,
            replica: preferences::Replica::start(&client, &mut state, &profile, cx),
            browser_tabs: browser::Tabs::new(&browser, &client, cx),
            client,
            profile,
            machine,
            files,
            documents: Default::default(),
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
            resetting_tab: None,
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
            sandbox_suspended: false,
            cloud_archives: Default::default(),
            workspace_offers: Default::default(),
            sidebar_symbols: Default::default(),
            pending_destination: None,
            peers: Vec::new(),
            host_fetch: None,
            updates: Default::default(),
            update_fetch: None,
            sent_sessions: Default::default(),
            pending_session: None,
            returning_message: None,
            pending_tool: None,
            pending: None,
            open_focus: Default::default(),
            opening_tabs: Default::default(),
            loading: true,
            selection: Default::default(),
            bots: None,
            bot_sidebar,
            bot_navigation: None,
            bot_sandboxes: bots::SandboxService::new(window, cx),
            bot_pages: Default::default(),
            inspector: None,
            hidden_files: None,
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
        self.reveal_pane(pane, None, window, cx);
    }

    fn receive(&mut self, update: Update, window: &mut Window, cx: &mut Context<Self>) {
        let previous = self.destination();
        let first = self.loading;
        let selection;
        let snapshot = matches!(&update, Update::Snapshot(..));
        let refresh_layouts = self.client.is_runner()
            || !matches!(&update,Update::Delta(delta) if delta.sessions_only());
        if matches!(update, Update::Catalog | Update::HarnessSettings) {
            self.harnesses_changed(cx);
        }
        match update {
            Update::IdentityMismatch => {
                desktop_transcript::retire_transcripts(Some(self.client.connection_id()), cx);
                desktop_chat::model_picker::Catalog::retire(Some(self.client.connection_id()), cx);
                self.transcripts.clear();
                #[cfg(feature = "screen")]
                {
                    self.desktop_window = None;
                }
                cx.emit(DeskEvent::IdentityMismatch);
                return;
            }
            Update::Offline(_) => {
                if self.offline.is_some() {
                    return;
                }
                self.bot_navigation = None;
                desktop_chat::model_picker::Catalog::expire(Some(self.client.connection_id()), cx);
                let name = self.machine.name.trim();
                self.offline = Some(if name.is_empty() || name.contains(char::is_control) {
                    "Reconnecting to the machine…".to_owned()
                } else {
                    format!("Reconnecting to {name}…")
                });
                cx.emit(ProjectUpdate);
                cx.emit(WorkspaceIndexUpdate);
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
            Update::HarnessNotice(notice) => {
                cx.emit(notice);
                return;
            }
            Update::ArchiveRestoreIncomplete {
                workspace,
                project,
                created_at,
            } => {
                self.restore_incomplete(&workspace, &project, &created_at, cx);
                return;
            }
            Update::Machine(machine) => {
                self.update_machine(self.client.connection_id(), machine, window, cx);
                cx.emit(fleet::PeerUpdate::Machine);
                self.desktop_changed(self.client.connection_id(), cx);
                return;
            }
            Update::Snapshot(machine, mut nav) => {
                if self.sandbox_suspended {
                    nav.set_sandbox_suspended(true);
                }
                self.update_machine(self.client.connection_id(), machine, window, cx);
                if first || self.offline.is_some() {
                    self.refresh_updates(cx);
                    self.refresh_features(cx);
                }
                if self.offline.take().is_some() {
                    self.refresh_tab_plugins(cx);
                    self.harnesses_changed(cx);
                    cx.emit(DeskEvent::SandboxProfilesChanged);
                    self.configure_bots(cx);
                    cx.emit(fleet::PeerUpdate::Bots);
                    cx.emit(DeskEvent::Reconnected);
                }
                self.loading = false;
                selection = self.archive_selection(cx);
                let changes = attention::changes(
                    attention::Origin::Snapshot,
                    &self.machine.id,
                    &self.nav,
                    &nav.sessions,
                );
                self.sync_runner_settings(&nav.sessions, cx);
                self.nav = *nav;
                self.checked_tab_writes(cx);
                cx.emit(ProjectUpdate);
                cx.emit(WorkspaceIndexUpdate);
                self.publish_attention(changes, cx);
                self.publish_bot_navigation(cx);
                self.inspector_activity(cx);
                self.refresh_sections(cx);
                self.refresh_preferences(cx);
            }
            Update::Delta(mut delta) => {
                if delta.cursor() <= self.nav.event_cursor {
                    return;
                }
                if self.sandbox_suspended {
                    delta.suspend_activity();
                }
                let changes = attention::changes(
                    attention::Origin::Live,
                    &self.machine.id,
                    &self.nav,
                    delta.sessions(),
                );
                selection = if self
                    .state
                    .selected
                    .as_deref()
                    .and_then(|id| delta.workspace_archive_state(id))
                    .is_some_and(|archived| archived != self.archived())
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
                if delta.affects_project_list(&self.nav) {
                    cx.emit(ProjectUpdate);
                }
                if self.routes.account.is_some() && delta.affects_workspace_search(&self.nav) {
                    cx.emit(WorkspaceIndexUpdate);
                }
                let unchanged = self.bot_navigation.as_mut().is_some_and(|bots| {
                    bots.advance_if_unchanged(
                        self.client.connection_id(),
                        &self.machine,
                        &self.nav,
                        &delta,
                    )
                });
                self.sync_runner_settings(delta.sessions(), cx);
                self.nav.apply(*delta);
                self.publish_attention(changes, cx);
                if unchanged {
                    self.apply_bot_navigation(cx);
                } else if refresh_bots {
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
                return;
            }
            Update::SandboxProfiles => {
                cx.emit(DeskEvent::SandboxProfilesChanged);
                return;
            }
            Update::SandboxRecords => {
                cx.emit(DeskEvent::SandboxRecordsChanged);
                if let Some(view) = self.settings_pane() {
                    view.update(cx, |pane, cx| pane.refresh(cx));
                }
                return;
            }
            Update::FeatureFlags => {
                self.refresh_features(cx);
                return;
            }
            Update::FirstRun => {
                if self.client.is_local_installation(&self.machine) {
                    cx.emit(DeskEvent::SetupChanged);
                }
                return;
            }
            Update::Mcp { .. } => {
                self.refresh_tab_plugins(cx);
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
            Update::Skills => {
                desktop_settings::SettingsPane::skills_changed(self.client.connection_id(), cx);
                if let Some(view) = self.settings_pane()
                    && view.read(cx).current_tab() == desktop_settings::SettingsTab::Skills
                {
                    view.update(cx, |pane, cx| pane.refresh(cx));
                }
                return;
            }
            Update::Settings | Update::LegacySettings | Update::HarnessSettings => {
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
        if refresh_layouts {
            self.browser_tabs
                .icons
                .update(cx, |icons, cx| icons.refresh(&self.nav, snapshot, cx));
            self.archives.reconcile_restores(&self.nav);
        }
        let replaced = self.reconcile_navigation(refresh_layouts, window, cx);
        self.refresh_palette_activity(cx);
        self.sync_bot_outboxes(cx);
        let moved = self.reconcile_archive(selection, cx);
        cx.emit(fleet::PeerUpdate::Navigation);
        let opened = self.finish_open();
        let changed = moved || previous != self.destination();
        self.show(first || opened || changed, window, cx);
        if opened || changed || replaced {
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
        let local = self.live_titles.get(&pane.id).map(String::as_str);
        pane.terminal_title(local)
            .or(local)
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
        if visible {
            self.owner
                .restore_panels(&mut self.state, &self.profile.read(cx).preferences);
        } else {
            self.panels.drawer = None;
        }
        self.sync_sidebar_git(cx);
        self.configure_bots(cx);
        if !visible {
            self.manual_unread = None;
            self.returning_message = None;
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

    pub(crate) fn verified_navigation(&self) -> Option<&Navigation> {
        (!self.loading && self.offline.is_none() && !self.client.is_runner()).then_some(&self.nav)
    }

    pub fn machine_id(&self) -> &str {
        &self.machine.id
    }

    pub fn can_present_setup(&self) -> bool {
        self.visible && self.overlay.is_none() && self.client.is_local_installation(&self.machine)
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
