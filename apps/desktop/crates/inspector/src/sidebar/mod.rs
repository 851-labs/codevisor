mod activities;
mod data;
mod fetch;
mod info;
mod meters;
mod view;

use crate::{FileRoute, InspectorEvent, gallery::Gallery, routes::Routes, tree::Tree};
use data::WorkspaceData;
use desktop_core::Client;
use gpui::{prelude::*, *};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    time::Duration,
};

#[derive(Debug, Clone, Copy, Default, Eq, PartialEq, Hash)]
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

/// The workspace sidebar fills its host. The Swift layout targets a width of about 300 px.
pub struct Inspector {
    client: Client,
    workspace_id: String,
    session_id: Option<String>,
    cwd: String,
    tab: Tab,
    focus: FocusHandle,
    tabs: ScrollHandle,
    offsets: HashMap<Tab, ScrollHandle>,
    collapsed: HashSet<&'static str>,
    data: WorkspaceData,
    loading: HashMap<&'static str, Task<()>>,
    errors: BTreeMap<&'static str, String>,
    tree: Option<Entity<Tree>>,
    routes: Routes,
    active_file: Option<String>,
    galleries: HashMap<Tab, Entity<Gallery>>,
    detail: Option<String>,
    output: Option<String>,
    pending: Option<String>,
    visible_changes: usize,
    tick: u32,
}

impl EventEmitter<InspectorEvent> for Inspector {}

impl Inspector {
    pub fn new(
        client: Client,
        workspace_id: String,
        session_id: Option<String>,
        cwd: String,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        crate::keyboard::install(cx);
        let mut inspector = Self {
            client,
            workspace_id,
            session_id: session_id.filter(|s| !s.is_empty()),
            cwd,
            tab: Tab::Info,
            focus: cx.focus_handle().tab_stop(true),
            tabs: ScrollHandle::new(),
            offsets: HashMap::new(),
            collapsed: HashSet::new(),
            data: WorkspaceData::default(),
            loading: HashMap::new(),
            errors: BTreeMap::new(),
            tree: None,
            routes: Routes::default(),
            active_file: None,
            galleries: HashMap::new(),
            detail: None,
            output: None,
            pending: None,
            visible_changes: 12,
            tick: 0,
        };
        inspector.refresh(cx);
        cx.spawn_in(window, async move |weak, cx| {
            loop {
                cx.background_executor().timer(Duration::from_secs(3)).await;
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

    pub fn tab(&self) -> InspectorTab {
        self.tab
    }

    /// Install a host listener for replaceable previews and file renames.
    pub fn on_file_route(
        mut self,
        handler: impl Fn(&FileRoute, &mut Window, &mut App) + 'static,
    ) -> Self {
        self.routes = Routes::new(handler);
        self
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
        let Some(index) = self.available().iter().position(|t| *t == tab) else {
            return;
        };
        if self.tab == tab {
            return;
        }
        self.tab = tab;
        self.tabs.scroll_to_item(index);
        self.loading.clear();
        self.errors.clear();
        self.tick = 0;
        match tab {
            Tab::Files if self.tree.is_none() => {
                let tree =
                    cx.new(|cx| Tree::new(self.client.clone(), self.cwd.clone(), window, cx));
                if let Some(path) = &self.active_file {
                    tree.update(cx, |tree, cx| tree.select_file(path, cx));
                }
                cx.subscribe_in(&tree, window, |this, _, route: &FileRoute, win, cx| {
                    this.routes.dispatch(route, win, cx)
                })
                .detach();
                self.forward(&tree, cx);
                self.tree = Some(tree);
            }
            Tab::Media | Tab::Links if !self.galleries.contains_key(&tab) => {
                let gallery = cx.new(|cx| {
                    Gallery::new(
                        self.client.clone(),
                        self.workspace_id.clone(),
                        tab == Tab::Media,
                        cx,
                    )
                });
                self.forward(&gallery, cx);
                self.galleries.insert(tab, gallery);
            }
            _ => self.refresh(cx),
        }
        cx.notify();
    }

    /// Refresh the visible tab. In-flight reads are coalesced by resource.
    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        match self.tab {
            Tab::Info => self.load_info(cx),
            Tab::Harness => self.load_harness(cx),
            Tab::Machine => self.load_stats(cx),
            Tab::Media | Tab::Links => {
                if let Some(view) = self.galleries.get(&self.tab) {
                    view.update(cx, |v, cx| v.refresh(cx));
                }
            }
            Tab::Files => {
                if let Some(tree) = &self.tree {
                    tree.update(cx, |v, cx| v.refresh(cx));
                }
            }
        }
        cx.notify();
    }

    fn forward<T: EventEmitter<InspectorEvent> + 'static>(
        &self,
        child: &Entity<T>,
        cx: &mut Context<Self>,
    ) {
        cx.subscribe(child, |_, _, event: &InspectorEvent, cx| {
            cx.emit(event.clone())
        })
        .detach();
    }

    fn available(&self) -> Vec<Tab> {
        [
            Tab::Info,
            Tab::Harness,
            Tab::Machine,
            Tab::Media,
            Tab::Links,
            Tab::Files,
        ]
        .into_iter()
        .filter(|tab| *tab != Tab::Harness || self.session_id.is_some())
        .collect()
    }

    fn poll(&mut self, cx: &mut Context<Self>) {
        self.tick = self.tick.wrapping_add(1);
        match self.tab {
            Tab::Machine => self.load_stats(cx),
            Tab::Info => {
                self.load_tasks(cx);
                if self.tick.is_multiple_of(5) {
                    self.load_changes(cx);
                }
                if self.tick.is_multiple_of(20) {
                    self.load_info(cx);
                }
                if let Some(key) = self.detail.clone()
                    && self.output.is_some()
                {
                    self.load_output(key, cx);
                }
            }
            Tab::Harness if self.tick.is_multiple_of(40) => self.load_harness(cx),
            _ => {}
        }
    }
}
