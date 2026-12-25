mod activities;
mod agents;
mod automations;
mod clients;
mod data;
mod debug;
mod desktop;
mod disclosure;
mod fetch;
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
pub use agents::{AgentFamilies, ChildAgentEvent, ChildAgents};
pub use clients::InspectorClients;
use clients::{Scope, TreeKey};
use data::WorkspaceData;
pub use debug::BotTranscriptEvent;
pub use desktop::{DesktopAction, DesktopEvent};
use desktop_core::Client;
pub use disclosure::InspectorDisclosure;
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
        previous: Option<&Entity<Self>>,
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
        let existing = previous.and_then(|view| {
            let key = clients.tree_key(&workspace_id, &files_root)?;
            view.update(cx, |old, _| old.take_tree(key))
        });
        let mut inspector = Self {
            clients,
            workspace_id,
            session_id: session_id.filter(|s| !s.is_empty()),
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
                            this.poll(cx);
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
        let previous = self.tab;
        self.show(tab, window, cx);
        if previous != self.tab {
            cx.emit(self.tab);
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
            Tab::Files if self.tree.is_some() => self.files_changed = true,
            Tab::Files => {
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

    fn take_tree(&mut self, key: TreeKey<'_>) -> Option<Entity<Tree>> {
        let current = self
            .clients
            .tree_key(&self.workspace_id, &self.files_root)?;
        if current != key {
            return None;
        }
        let tree = self.tree.take()?;
        self.tree_callbacks = TreeCallbacks::default();
        Some(tree)
    }

    fn bind_tree(&mut self, tree: Entity<Tree>, window: &mut Window, cx: &mut Context<Self>) {
        let owner = cx.weak_entity();
        tree.update(cx, |tree, cx| {
            let id = cx.entity_id();
            tree.set_activation_guard(move |cx| {
                owner.upgrade().is_some_and(|owner| {
                    let inspector = owner.read(cx);
                    inspector.tab == Tab::Files
                        && inspector
                            .tree
                            .as_ref()
                            .is_some_and(|tree| tree.entity_id() == id)
                        && (inspector.active)(cx)
                })
            });
        });
        let routes = cx.subscribe_in(&tree, window, |this, tree, route: &FileRoute, win, cx| {
            tree.update(cx, |_, cx| {
                this.tree_callbacks.routes.dispatch(route, win, cx)
            });
        });
        let events = cx.subscribe(&tree, |this, _, event: &InspectorEvent, cx| {
            this.emit_scoped(Scope::Files, event.clone(), cx);
        });
        self.tree_callbacks._subscriptions = Some([routes, events]);
        self.tree = Some(tree);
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

    fn poll(&mut self, cx: &mut Context<Self>) {
        self.tick = self.tick.wrapping_add(1);
        match self.tab {
            Tab::Files if self.files_changed => {
                if let Some(tree) = &self.tree
                    && tree.update(cx, Tree::refresh_when_idle)
                {
                    self.files_changed = false;
                }
            }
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
