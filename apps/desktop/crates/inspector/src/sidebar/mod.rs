mod activities;
mod agents;
mod automations;
mod clients;
mod data;
mod debug;
mod desktop;
mod disclosure;
mod fetch;
mod files;
#[cfg(all(debug_assertions, any(target_os = "macos", target_os = "linux")))]
mod frame;
mod harness;
mod info;
mod meters;
mod mirrors;
mod place;
mod refresh;
mod runner;
mod tabs;
mod view;

pub use crate::gallery::LightboxOpen;
use crate::{FileRoute, InspectorEvent, gallery::Gallery, routes::Routes, tree::Tree};
pub use agents::{AgentFamilies, AgentWorkspace, AgentWorkspaceMenu, ChildAgentEvent, ChildAgents};
pub use clients::InspectorClients;
use clients::{Scope, TreeKey};
use data::WorkspaceData;
pub use debug::BotTranscriptEvent;
pub use desktop::{DesktopAction, DesktopEvent};
use desktop_core::Client;
pub use disclosure::InspectorDisclosure;
pub use files::InspectorFiles;
use gpui::{prelude::*, *};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    rc::Rc,
    time::Duration,
};

#[derive(
    Debug, Clone, Copy, Default, Eq, PartialEq, Hash, serde::Serialize, serde::Deserialize,
)]
#[serde(rename_all = "camelCase")]
pub enum InspectorTab {
    #[default]
    Info,
    Harness,
    Machine,
    Media,
    Links,
    Files,
}
use InspectorTab as Tab;

pub struct InspectorTarget {
    pub workspace_id: String,
    pub session_id: Option<String>,
    pub cwd: String,
    pub tab: InspectorTab,
}

#[derive(Default)]
struct TreeCallbacks {
    owner: Rc<()>,
    routes: Routes,
    _subscriptions: Option<[Subscription; 2]>,
}

pub struct Inspector {
    clients: InspectorClients,
    workspace_id: String,
    session_id: Option<String>,
    session_harness: harness::SessionHarness,
    cwd: String,
    tab: Tab,
    show_harness: bool,
    focus: FocusHandle,
    tabs: tabs::TabStrip,
    active: Box<dyn Fn(&App) -> bool>,
    offsets: HashMap<Tab, ScrollHandle>,
    collapsed: BTreeSet<String>,
    desktop: desktop::Desktop,
    gallery_refresh: Option<Task<()>>,
    data: WorkspaceData,
    agent_place: Option<place::AgentPlace>,
    debug: debug::DebugSection,
    agents: agents::Agents,
    automations: automations::Automations,
    loading: HashMap<&'static str, Task<()>>,
    errors: BTreeMap<&'static str, String>,
    files_root: String,
    tree: Option<Entity<Tree>>,
    file_observation: Rc<dyn Fn(&App) -> bool>,
    files_changed: bool,
    tree_callbacks: TreeCallbacks,
    active_file: Option<String>,
    galleries: HashMap<Tab, refresh::GalleryPanel>,
    can_open_in_tab: bool,
    detail: Option<activities::ActivityKey>,
    output: Option<String>,
    pending: Option<String>,
    visible_changes: usize,
    tick: u32,
}

impl EventEmitter<InspectorEvent> for Inspector {}
impl EventEmitter<LightboxOpen> for Inspector {}
impl EventEmitter<DesktopEvent> for Inspector {}
impl EventEmitter<InspectorDisclosure> for Inspector {}
impl EventEmitter<BotTranscriptEvent> for Inspector {}
impl EventEmitter<ChildAgentEvent> for Inspector {}
impl EventEmitter<InspectorTab> for Inspector {}

impl Inspector {
    pub fn new(
        client: Client,
        workspace_id: String,
        session_id: Option<String>,
        cwd: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::open(
            client,
            InspectorTarget {
                workspace_id,
                session_id,
                cwd,
                tab: Tab::Info,
            },
            None,
            window,
            cx,
        )
    }

    pub fn open(
        clients: impl Into<InspectorClients>,
        target: InspectorTarget,
        previous: Option<InspectorFiles>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        crate::keyboard::install(cx);
        let clients = clients.into();
        let InspectorTarget {
            workspace_id,
            session_id,
            cwd: files_root,
            tab,
        } = target;
        let cwd = clients.workspace_cwd(&files_root);
        let existing =
            previous.and_then(|files| files.restore(clients.tree_key(&workspace_id, &files_root)?));
        let mut inspector = Self {
            clients,
            workspace_id,
            session_id: session_id.filter(|s| !s.is_empty()),
            session_harness: harness::SessionHarness::default(),
            cwd,
            tab: Tab::Info,
            show_harness: true,
            focus: cx.focus_handle().tab_stop(true),
            tabs: tabs::TabStrip::default(),
            active: Box::new(|_| true),
            offsets: HashMap::new(),
            collapsed: BTreeSet::new(),
            desktop: desktop::Desktop::default(),
            gallery_refresh: None,
            data: WorkspaceData::default(),
            agent_place: None,
            debug: debug::DebugSection::default(),
            agents: agents::Agents::default(),
            automations: automations::Automations::default(),
            loading: HashMap::new(),
            errors: BTreeMap::new(),
            files_root,
            tree: None,
            file_observation: Rc::new(|_| true),
            files_changed: false,
            tree_callbacks: TreeCallbacks::default(),
            active_file: None,
            galleries: HashMap::new(),
            can_open_in_tab: true,
            detail: None,
            output: None,
            pending: None,
            visible_changes: 12,
            tick: 0,
        };
        if let Some(tree) = existing {
            inspector.bind_tree(tree, window, cx);
        }
        if tab == Tab::Info || !inspector.available().contains(&tab) {
            inspector.refresh(cx);
        } else {
            inspector.show(tab, window, cx);
        }
        cx.spawn_in(window, async move |weak, cx| {
            loop {
                cx.background_executor().timer(Duration::from_secs(1)).await;
                let alive = cx.update(|window, cx| {
                    weak.update(cx, |this, cx| {
                        if window.is_window_active() && this.focus.is_rendered(window) {
                            this.poll(window, cx);
                        }
                    })
                    .is_ok()
                });
                if !matches!(alive, Ok(true)) {
                    break;
                }
            }
        })
        .detach();
        inspector
    }

    pub fn with_activation_guard(mut self, active: impl Fn(&App) -> bool + 'static) -> Self {
        self.active = Box::new(active);
        self
    }

    fn can_activate(&self, cx: &App) -> bool {
        !cx.has_active_drag() && (self.active)(cx)
    }

    pub fn tab(&self) -> InspectorTab {
        self.tab
    }

    pub fn loading_files(&self, cx: &App) -> bool {
        self.tab == InspectorTab::Files
            && self
                .tree
                .as_ref()
                .is_some_and(|tree| tree.read(cx).loading_root())
    }

    pub fn on_file_route(
        mut self,
        handler: impl Fn(&FileRoute, &mut Window, &mut App) + 'static,
    ) -> Self {
        let owner = Rc::downgrade(&self.tree_callbacks.owner);
        self.tree_callbacks.routes = Routes::new(move |route, window, cx| {
            if owner.upgrade().is_some() {
                handler(route, window, cx);
            }
        });
        self
    }

    pub fn search_files(&self, window: &mut Window, cx: &mut App) {
        if self.tab == Tab::Files
            && let Some(tree) = &self.tree
        {
            tree.update(cx, |v, cx| v.focus_search(window, cx));
        }
    }

    pub fn set_chat_active(
        &mut self,
        active: bool,
        preferred: InspectorTab,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.session_id.is_none() || self.show_harness == active {
            return;
        }
        self.show_harness = active;
        self.tabs.remeasure();
        if preferred == Tab::Harness || !self.available().contains(&self.tab) {
            self.show(self.available().resolve(preferred), window, cx);
        }
        cx.notify();
    }

    pub fn set_active_file(&mut self, path: Option<String>, cx: &mut Context<Self>) {
        if self.active_file == path {
            return;
        }
        self.active_file = path;
        if let (Some(tree), Some(path)) = (&self.tree, &self.active_file) {
            tree.update(cx, |tree, cx| tree.select_file(path, cx));
        }
    }

    pub fn select(&mut self, tab: InspectorTab, window: &mut Window, cx: &mut Context<Self>) {
        if self.tab == tab {
            self.tabs.reveal_selected();
            cx.notify();
            return;
        }

        self.show(tab, window, cx);
        if self.tab == tab {
            cx.emit(tab);
        }
    }

    fn show(&mut self, tab: Tab, window: &mut Window, cx: &mut Context<Self>) {
        if self.tab == tab || !self.available().contains(&tab) {
            return;
        }
        if self.tab == Tab::Media {
            self.dismiss_lightbox(window, cx);
        }
        self.tab = tab;
        self.close_activity();
        self.desktop.hide();
        self.gallery_refresh = None;
        self.debug.hide();
        self.automations.hide();
        self.loading.clear();
        self.errors.clear();
        self.tick = 0;
        match tab {
            Tab::Files => {
                if let Some(tree) = &self.tree {
                    self.files_changed = !tree.update(cx, Tree::refresh_on_show);
                    cx.notify();
                    return;
                }
                let tree = cx.new(|cx| {
                    Tree::new(
                        self.clients.files().clone(),
                        self.files_root.clone(),
                        window,
                        cx,
                    )
                    .compact()
                });
                if let Some(path) = &self.active_file {
                    tree.update(cx, |tree, cx| tree.select_file(path, cx));
                }
                self.bind_tree(tree, window, cx);
            }
            Tab::Media | Tab::Links if !self.galleries.contains_key(&tab) => {
                self.create_gallery(tab, window, cx);
            }
            _ => self.refresh(cx),
        }
        cx.notify();
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        match self.tab {
            Tab::Info => self.load_info(cx),
            Tab::Harness => self.load_harness(cx),
            Tab::Machine => {
                self.load_stats(cx);
                self.load_desktop(cx);
            }
            Tab::Media | Tab::Links => self.refresh_gallery(cx),
            Tab::Files => {
                if let Some(tree) = &self.tree {
                    self.files_changed = false;
                    tree.update(cx, |v, cx| v.refresh(cx));
                }
            }
        }
        cx.notify();
    }

    fn available(&self) -> tabs::Available {
        tabs::Available::new(
            self.show_harness && self.session_id.is_some(),
            self.clients.workspace.is_runner(),
        )
    }

    fn poll(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.tick = self.tick.wrapping_add(1);
        match self.tab {
            Tab::Files if self.can_activate(cx) => self.poll_files(window, cx),
            Tab::Machine if self.tick.is_multiple_of(3) => {
                self.load_stats(cx);
                self.load_desktop(cx);
            }
            Tab::Info => {
                self.follow_activity(cx);
                if self.tick.is_multiple_of(60) {
                    self.load_info(cx);
                    return;
                }
                if self.tick.is_multiple_of(15) {
                    self.load_changes(cx);
                } else if self.tick.is_multiple_of(5) {
                    self.load_mirrors(cx);
                }
                if self.tick.is_multiple_of(3) {
                    self.load_session_activity(cx);
                }
                if self.tick.is_multiple_of(5) {
                    self.load_commands(cx);
                }
                if !self.collapsed.contains("Tasks")
                    && (!self.data.tasks.is_empty() || !self.data.commands.is_empty())
                {
                    cx.notify();
                }
            }
            Tab::Harness if self.tick.is_multiple_of(120) => self.load_harness(cx),
            Tab::Harness if self.tick.is_multiple_of(60) && self.data.limits.is_some() => {
                cx.notify()
            }
            _ => {}
        }
    }
}
