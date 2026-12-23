use desktop_notifications::{ChatAttentionEvent, ChatAttentionKind, ChatNotificationManager};
mod archived;
mod blank;
mod bots;
mod commands;
mod control;
mod inspect;
pub(crate) mod menu;
mod panes;
mod rename;
mod settings;
mod sidebar;
mod view;
mod workspace;

use crate::{
    launch::{Existing, LaunchEvent, Launcher},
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
    OtherServer,
    Reset,
    Connect(String, Option<String>),
}

pub struct Desk {
    #[cfg(feature = "voice")]
    calls: Entity<desktop_voice::VoiceCallCenter>,
    #[cfg(feature = "voice")]
    voice_enabled: bool,
    notifications: ChatNotificationManager,
    client: Client,
    profile: Entity<Profile>,
    machine: Machine,
    files: Option<desktop_inspector::InspectorProfile>,
    browser: desktop_browser::BrowserProfile,
    nav: Navigation,
    state: ServerState,
    sections: sidebar::SectionState,
    manual_unread: Option<(String, u64)>,
    focus: FocusHandle,
    home: Entity<Launcher>,
    archived_chat: Option<archived::Archive>,
    views: HashMap<String, Content>,
    live_titles: HashMap<String, String>,
    overlay: Option<Overlay>,
    closed: Vec<Pane>,
    back: Vec<Destination>,
    forward: Vec<Destination>,
    offline: Option<String>,
    notice: Option<String>,
    reload: mpsc::Sender<()>,
    visible: bool,
    account_visible: bool,
    pane_menu_open: bool,
    sidebar_menu: Option<gpui::EntityId>,
    split_drop: Option<(String, Direction)>,
    control_task: Option<Task<()>>,
    _feed: Task<()>,
    pending_session: Option<String>,
    pending: Option<Open>,
    loading: bool,
    bots: Option<bots::Bots>,
    bot_options: desktop_bots::BotEditorOptions,
    inspector: Option<inspect::Details>,
    cloud: Option<desktop_machines::CloudSession>,
    account_session: Option<desktop_settings::CloudSession>,
    settings_view: Option<Entity<desktop_settings::SettingsPane>>,
    machines_view: Option<gpui::WeakEntity<desktop_machines::MachinesPane>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Destination {
    workspace: String,
    pane: String,
}

struct Open {
    target: Destination,
    split: Option<(String, Direction)>,
}

impl EventEmitter<DeskEvent> for Desk {}

impl Desk {
    pub fn new(
        client: Client,
        machine: Machine,
        profile: Entity<Profile>,
        notifications: ChatNotificationManager,
        #[cfg(feature = "voice")] calls: Entity<desktop_voice::VoiceCallCenter>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        #[cfg(feature = "voice")]
        {
            cx.observe(&calls, |_, _, cx| cx.notify()).detach();
            let source = client.clone();
            desktop_ui::run(
                cx,
                async move { source.get::<serde_json::Value>("/v1/feature-flags").await },
                |this, result, _| {
                    this.voice_enabled = result.ok().is_some_and(|data| {
                        data["flags"].as_array().is_some_and(|flags| {
                            flags
                                .iter()
                                .any(|f| f["id"] == "voice" && f["enabled"] == true)
                        })
                    });
                },
            )
            .detach();
        }
        let dir = &profile.read(cx).dir;
        let files = desktop_inspector::InspectorProfile::new(dir, &machine.id).ok();
        let browser = desktop_browser::BrowserProfile::new(dir, &machine.id);
        cx.on_release(|desk, _| {
            if let Some(files) = &desk.files
                && let Err(error) = files.shutdown()
            {
                eprintln!("Cannot finish saving editor drafts. {error}");
            }
        })
        .detach();
        let state = profile
            .read(cx)
            .preferences
            .servers
            .get(&machine.id)
            .cloned()
            .unwrap_or_default();
        cx.observe_window_activation(window, |desk, w, _| {
            if desk.visible && w.is_window_active() && desk.overlay.is_none() {
                desk.read_current();
            }
        })
        .detach();
        let sync::Feed {
            reload,
            mut updates,
        } = sync::subscribe(client.clone());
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
        Self {
            notifications,
            #[cfg(feature = "voice")]
            calls,
            #[cfg(feature = "voice")]
            voice_enabled: false,
            home: Self::launcher(
                client.clone(),
                &machine.id,
                &profile,
                &state,
                None,
                window,
                cx,
            ),
            client,
            profile,
            machine,
            files,
            browser,
            state,
            focus: cx.focus_handle(),
            nav: Navigation::default(),
            sections: sidebar::SectionState::default(),
            manual_unread: None,
            archived_chat: None,
            views: HashMap::new(),
            live_titles: HashMap::new(),
            overlay: None,
            closed: Vec::new(),
            back: Vec::new(),
            forward: Vec::new(),
            offline: None,
            notice: None,
            reload,
            visible: false,
            control_task: None,
            account_visible: false,
            pane_menu_open: false,
            sidebar_menu: None,
            split_drop: None,
            _feed: feed,
            pending_session: None,
            pending: None,
            loading: true,
            bots: None,
            bot_options: Default::default(),
            inspector: None,
            settings_view: None,
            machines_view: None,
            cloud: None,
            account_session: None,
        }
    }

    fn launcher(
        client: Client,
        machine: &str,
        profile: &Entity<Profile>,
        state: &ServerState,
        existing: Option<Existing>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Entity<Launcher> {
        let drafts = profile.read(cx).drafts.clone();
        let launcher = cx.new(|cx| {
            Launcher::new(
                client,
                machine.to_owned(),
                drafts,
                state,
                existing,
                window,
                cx,
            )
        });
        cx.subscribe_in(
            &launcher,
            window,
            |this, _, event: &LaunchEvent, window, cx| match event {
                LaunchEvent::Sent(pane) => {
                    this.state.sidebar = true;
                    this.reveal_pane(pane, None, window, cx);
                }
                LaunchEvent::Preferred(key) => {
                    this.state.preferred_model = Some(key.clone());
                    this.apply_bot_options(cx);
                    this.save(cx);
                }
                LaunchEvent::Settings => this.settings(window, cx),
                LaunchEvent::ManageProjects(project) => {
                    this.settings(window, cx);
                    if let Some(view) = &this.settings_view {
                        view.update(cx, |settings, cx| match project {
                            Some(id) => settings.show_project(id.clone(), cx),
                            None => settings.show(desktop_settings::SettingsTab::Projects, cx),
                        });
                    }
                }
            },
        )
        .detach();
        launcher
    }

    fn save(&self, cx: &mut Context<Self>) {
        self.profile.update(cx, |profile, _| {
            profile
                .preferences
                .servers
                .insert(self.machine.id.clone(), self.state.clone());
            profile.save();
        });
    }

    fn receive(&mut self, update: Update, window: &mut Window, cx: &mut Context<Self>) {
        let previous = self.destination();
        let first = self.loading;
        match update {
            Update::Offline(error) => {
                self.offline = Some(error);
                cx.notify();
                return;
            }
            Update::Snapshot(machine, nav) => {
                if machine.id != self.machine.id {
                    self.offline = Some(
                        "The server at this address changed. Connect again to review it."
                            .to_owned(),
                    );
                    cx.notify();
                    return;
                }
                self.offline = None;
                self.loading = false;
                self.nav = *nav;
                self.refresh_sections(cx);
                if let Some(id) = self.pending_session.take() {
                    if let Some(pane) = self.nav.pane_for_session(&id) {
                        self.pending = Some(Open {
                            target: Destination {
                                workspace: pane.workspace_id.clone(),
                                pane: pane.id.clone(),
                            },
                            split: None,
                        });
                    } else {
                        self.notice = Some("This chat is not present on this machine.".into());
                    }
                }
            }
            Update::Delta(delta) => {
                for session in delta.sessions() {
                    let Some(kind) = attention(&session.sidebar_state) else {
                        continue;
                    };
                    if self.nav.session(&session.id).is_some_and(|old| {
                        old.latest_attention_sequence == session.latest_attention_sequence
                            && old.sidebar_state == session.sidebar_state
                    }) {
                        continue;
                    }
                    if session.is_archived
                        || self.visible
                            && window.is_window_active()
                            && self.current().and_then(Pane::session_id) == Some(&session.id)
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
                        &self.profile.read(cx).preferences.settings,
                        window.is_window_active(),
                    );
                }
                self.nav.apply(*delta);
            }
            Update::Catalog => {
                self.home.update(cx, |home, cx| home.reload(cx));
                return;
            }
            Update::Settings => {
                self.refresh_sections(cx);
                if let Some(view) = &self.settings_view {
                    view.update(cx, |pane, cx| pane.refresh(cx));
                }
                return;
            }
            Update::Bots => {
                self.refresh_bots(cx);
                return;
            }
        }
        self.reconcile();
        let opened = self.finish_open();
        let changed = previous != self.destination();
        self.show(first || opened || changed, window, cx);
        if opened || changed {
            self.save(cx);
        }
    }

    fn reconcile(&mut self) {
        crate::layout::NewTab::project(&mut self.state.new_tabs, &mut self.nav);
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
        self.views.retain(|id, content| {
            self.nav.pane(id).is_some_and(|pane| {
                !archived.contains(pane.workspace_id.as_str()) && content.matches(pane)
            })
        });
        self.live_titles.retain(|id, _| self.views.contains_key(id));
        let main_sessions: std::collections::HashSet<_> = self
            .nav
            .workspaces
            .iter()
            .filter_map(|w| w.main_session_id.as_deref())
            .collect();
        let mut panes = HashMap::<&str, Vec<&str>>::new();
        for pane in &self.nav.panes {
            let tabs = panes.entry(&pane.workspace_id).or_default();
            if pane
                .session_id()
                .is_some_and(|id| main_sessions.contains(id))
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
            self.state
                .layouts
                .entry(id.into())
                .or_default()
                .reconcile(ids);
        }
    }

    fn finish_open(&mut self) -> bool {
        let Some(open) = self.pending.as_ref() else {
            return false;
        };
        if self.nav.pane(&open.target.pane).is_none()
            || self.nav.workspace(&open.target.workspace).is_none()
        {
            return false;
        }
        let Some(Open { target, split }) = self.pending.take() else {
            return false;
        };
        self.record_history();
        self.state.selected = Some(target.workspace.clone());
        let layout = self.state.layouts.entry(target.workspace).or_default();
        if let Some((anchor, direction)) = split {
            layout.group(&target.pane, &anchor, direction);
        }
        layout.select(&target.pane);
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
            target: Destination {
                workspace: pane.workspace_id.clone(),
                pane: pane.id.clone(),
            },
            split,
        });
        if self.nav.pane(&pane.id) == Some(pane) && self.finish_open() {
            self.show(true, window, cx);
            self.save(cx);
        } else {
            self.refresh();
        }
    }

    fn refresh(&self) {
        let _ = self.reload.try_send(());
    }

    fn workspace(&self) -> Option<&Workspace> {
        self.nav.workspace(self.state.selected.as_ref()?)
    }

    fn layout(&self) -> Option<&Layout> {
        self.state.layouts.get(self.state.selected.as_ref()?)
    }

    fn pane_title<'a>(&'a self, pane: &'a Pane) -> &'a str {
        self.live_titles
            .get(&pane.id)
            .map_or_else(|| self.nav.pane_title(pane), String::as_str)
    }

    fn current(&self) -> Option<&Pane> {
        self.nav.pane(&self.layout()?.focus)
    }

    fn destination(&self) -> Option<Destination> {
        Some(Destination {
            workspace: self.state.selected.clone()?,
            pane: self.layout()?.focus.clone(),
        })
    }

    fn record_history(&mut self) {
        if let Some(previous) = self.destination() {
            self.back.push(previous);
            if self.back.len() > 128 {
                self.back.remove(0);
            }
        }
        self.forward.clear();
    }

    fn go(&mut self, target: Option<Destination>, window: &mut Window, cx: &mut Context<Self>) {
        if self.destination() != target {
            self.record_history();
        }
        self.navigate(target, window, cx);
    }

    fn navigate(
        &mut self,
        target: Option<Destination>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.pending = None;
        self.pending_session = None;
        self.overlay = None;
        self.notice = None;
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
        self.go(
            Some(Destination {
                workspace: id.into(),
                pane,
            }),
            window,
            cx,
        );
    }

    pub fn set_account_visible(&mut self, visible: bool, cx: &mut Context<Self>) {
        self.account_visible = visible;
        cx.notify();
    }

    fn modal_open(&self) -> bool {
        self.account_visible || self.overlay.is_some()
    }

    pub fn set_visible(&mut self, visible: bool, w: &mut Window, cx: &mut Context<Self>) {
        self.visible = visible;
        if !visible {
            self.control_task = None;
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
        if let Some(files) = self.files.take()
            && let Err(error) = files.reset_local()
        {
            eprintln!("Could not remove local editor drafts. {error}");
        }
    }

    pub fn machine_id(&self) -> &str {
        &self.machine.id
    }

    pub fn pick_session(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(pane) = self.nav.pane_for_session(id).cloned() {
            self.reveal_pane(&pane, None, window, cx);
        } else {
            self.pending_session = Some(id.into());
            self.pending = None;
            self.refresh();
            cx.notify();
        }
    }

    fn dismiss(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.overlay = None;
        self.settings_view = None;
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
