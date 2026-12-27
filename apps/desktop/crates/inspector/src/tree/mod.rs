mod changes;
mod directory;
mod download;
mod drag;
mod edit;
mod entry;
mod keys;
mod menu;
mod model;
mod observe;
mod picker;
mod removal;
mod scope;
mod spring;
mod transfers;
mod view;

use crate::{FileRoute, InspectorEvent, paths};
use changes::Change;
use desktop_core::Client;
use desktop_ui::run;
use edit::Edit;
use gpui::{prelude::*, *};
use gpui_component::WindowExt;
use gpui_component::input::{InputEvent, InputState};
use keys::{Open, TypeSelect};
use model::{Entry, Listing, Model};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::sync::Semaphore;

pub(super) struct Tree {
    active: Box<dyn Fn(&App) -> bool>,
    hidden: bool,
    hover: Option<spring::Hover>,
    client: Client,
    file_source: Arc<Client>,
    model: Model,
    observation: observe::Observation,
    search: Entity<InputState>,
    compact: bool,
    show_search: bool,
    field: Entity<InputState>,
    form: Option<Edit>,
    focus: FocusHandle,
    scroll: UniformListScrollHandle,
    loading: HashMap<String, Task<()>>,
    requests: Arc<Semaphore>,
    query_task: Option<Task<()>>,
    removal: Option<removal::Removal>,
    busy: bool,
    transfers: transfers::Transfers,
    saved: Option<(String, Task<()>)>,
    message: Option<String>,
    typed: TypeSelect,
    picker: Option<picker::Picker>,
    _changes: Subscription,
}

impl EventEmitter<InspectorEvent> for Tree {}
impl EventEmitter<FileRoute> for Tree {}

impl Tree {
    pub fn new(client: Client, root: String, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search files"));
        let field = cx.new(|cx| InputState::new(window, cx).placeholder("Name"));
        cx.subscribe_in(
            &search,
            window,
            |this, _, event: &InputEvent, window, cx| match event {
                InputEvent::Change => this.search(cx),
                InputEvent::PressEnter { secondary, .. } if this.picker.is_some() => {
                    this.confirm(*secondary, window, cx)
                }
                InputEvent::PressEnter { .. } if !this.model.rows.is_empty() => {
                    this.focus.focus(window, cx);
                    this.model.select(0, false, false);
                    this.activate(0, Open::Keep, window, cx);
                }
                _ => {}
            },
        )
        .detach();
        cx.subscribe_in(
            &field,
            window,
            |this, _, event: &InputEvent, window, cx| match event {
                InputEvent::PressEnter { .. } => this.commit(true, window, cx),
                InputEvent::Blur if matches!(this.form, Some(Edit::Rename(_))) => {
                    this.commit(false, window, cx)
                }
                _ => {}
            },
        )
        .detach();
        let mut tree = Self {
            active: Box::new(|_| true),
            hidden: false,
            hover: None,
            file_source: Arc::new(client.clone()),
            client,
            model: Model::new(root),
            observation: Default::default(),
            search,
            field,
            focus: cx.focus_handle().tab_stop(true),
            form: None,
            scroll: UniformListScrollHandle::new(),
            loading: HashMap::new(),
            requests: Arc::new(Semaphore::new(5)),
            query_task: None,
            removal: None,
            busy: false,
            transfers: transfers::Transfers::default(),
            saved: None,
            message: None,
            typed: TypeSelect::default(),
            picker: None,
            _changes: Self::observe_changes(cx),
            compact: false,
            show_search: false,
        };
        cx.on_focus(&tree.focus, window, |_, _, cx| cx.notify())
            .detach();
        cx.on_blur(&tree.focus, window, |_, _, cx| cx.notify())
            .detach();
        tree.refresh(cx);
        tree
    }

    pub fn select_file(&mut self, path: &str, cx: &mut Context<Self>) {
        self.model.select_path(path);
        cx.notify();
    }

    pub(super) fn set_activation_guard(&mut self, guard: impl Fn(&App) -> bool + 'static) {
        self.active = Box::new(guard);
    }

    pub(super) fn hide(&mut self) -> bool {
        self.observation.reset();
        self.hidden = true;
        self.hover = None;
        self.set_activation_guard(|_| false);
        !self.busy && self.form.is_none() && !self.transfers.selecting()
    }

    pub(super) fn refresh_on_show(&mut self, cx: &mut Context<Self>) -> bool {
        if !std::mem::take(&mut self.hidden) || self.transfers.running() {
            return false;
        }
        self.refresh(cx);
        true
    }

    fn can_activate(&self, window: &mut Window, cx: &mut App) -> bool {
        !cx.has_active_drag() && self.interactive(window, cx)
    }

    fn interactive(&self, window: &mut Window, cx: &mut App) -> bool {
        !window.has_active_prompt() && !window.has_active_dialog(cx) && (self.active)(cx)
    }

    pub fn compact(mut self) -> Self {
        self.compact = true;
        self
    }

    pub fn focus_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.show_search = true;
        cx.notify();
        self.search.update(cx, |input, cx| input.focus(window, cx));
    }

    pub(crate) fn loading_root(&self) -> bool {
        self.loading.contains_key(&self.model.root)
    }

    pub(crate) fn frame_ready(&self, window: &Window) -> anyhow::Result<bool> {
        anyhow::ensure!(!self.hidden, "The Files tree is hidden.");
        let ready = self
            .model
            .root_ready(self.loading_root(), self.message.as_deref())?;
        Ok(ready && self.focus.is_rendered(window))
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        self.hover = None;
        if self.hidden || self.model.root.is_empty() {
            return;
        }
        self.loading.clear();
        self.message = None;
        self.model.prepare_refresh();
        self.load(self.model.root.clone(), cx);
        for folder in self.model.open.clone() {
            self.load(folder, cx);
        }
        if self.model.searching {
            self.search(cx);
        }
        cx.notify();
    }

    fn load(&mut self, path: String, cx: &mut Context<Self>) {
        self.observation.reset();
        if self.loading.contains_key(&path) {
            return;
        }
        let url = directory::entries(&path);
        let client = self.client.clone();
        let requests = self.requests.clone();
        let key = path.clone();
        let task = run(
            cx,
            async move {
                let _permit = requests.acquire().await?;
                client.get::<Listing>(&url).await
            },
            move |this, result, cx| {
                this.loading.remove(&path);
                if path == this.model.root && this.picker.is_none() && this.removal.is_none() {
                    this.check_removal(cx);
                }
                let removed = match result {
                    Ok(listing) => {
                        let root = this.model.root.clone();
                        let removed = this.model.list(path, listing);
                        if this.model.searching && root != this.model.root {
                            this.search(cx);
                        }
                        removed
                    }
                    Err(err) => {
                        this.model.failed(&path);
                        this.message = Some(err.to_string());
                        scope::Subtrees::default()
                    }
                };
                this.loading
                    .retain(|folder, _| this.model.requested(folder));
                this.retire(&removed);
                this.discard_stale_form();
                if !this.model.searching || !removed.is_empty() {
                    this.update_picker();
                }
            },
        );
        self.loading.insert(key, task);
    }

    fn discard_stale_form(&mut self) {
        if self
            .form
            .as_ref()
            .is_some_and(|edit| !edit.available(&self.model))
        {
            self.form = None;
        }
    }

    fn check_selection(&mut self, entries: &[Arc<Entry>]) -> bool {
        if self.model.matches_selection(entries) {
            return true;
        }
        self.message = Some("The selection changed. Review the files and try again.".into());
        false
    }

    fn search_in_folder(&mut self, folder: &str, window: &mut Window, cx: &mut Context<Self>) {
        let Some(query) = self.model.folder_query(folder) else {
            return;
        };
        self.search
            .update(cx, |input, cx| input.set_value(query, window, cx));
        self.focus_search(window, cx);
        self.search(cx);
    }

    fn search(&mut self, cx: &mut Context<Self>) {
        self.observation.reset();
        self.query_task = None;
        self.message = None;
        self.form = None;
        let query = self.search.read(cx).value();
        let url = self.model.begin_search(&query);
        self.update_picker();
        cx.notify();
        let Some(url) = url else { return };
        let directory = self.model.directory();
        let client = self.client.clone();
        self.query_task = Some(run(
            cx,
            async move {
                tokio::time::sleep(Duration::from_millis(200)).await;
                let client = &client;
                directory
                    .read(url, |request| async move {
                        client.get::<Listing>(&request).await
                    })
                    .await
            },
            |this, result, _| {
                this.query_task = None;
                match result {
                    Ok(listing) => {
                        this.model.finish_search(listing);
                        this.update_picker();
                        this.scroll.scroll_to_item(0, ScrollStrategy::Top);
                    }
                    Err(error) => this.operation_failed(&this.model.directory(), error),
                }
            },
        ));
    }

    fn operation_failed(&mut self, directory: &directory::Directory, error: anyhow::Error) {
        if error.is::<directory::Changed>() && *directory == self.model.directory() {
            self.query_task = None;
            self.model.reject_directory();
            self.form = None;
            self.update_picker();
        } else {
            self.message = Some(error.to_string());
        }
    }

    fn toggle(&mut self, path: String, cx: &mut Context<Self>) {
        self.observation.reset();
        if self.model.open.remove(&path) {
            self.loading.remove(&path);
        } else {
            self.model.open.insert(path.clone());
            self.load(path, cx);
        }
        self.model.rebuild();
        cx.notify();
    }

    fn activate(&mut self, index: usize, open: Open, window: &mut Window, cx: &mut Context<Self>) {
        let Some(row) = self.model.rows.get(index) else {
            return;
        };
        let entry = row.entry.clone();
        if entry.is_directory && self.model.searching {
            self.search_in_folder(&entry.path, window, cx);
        } else if entry.is_directory {
            self.toggle(entry.path.clone(), cx);
        } else {
            match open {
                Open::Preview => cx.emit(FileRoute::Preview(entry.path.clone())),
                Open::Keep => cx.emit(InspectorEvent::OpenFile(entry.path.clone())),
            }
        }
        cx.notify();
    }

    fn folder(&self) -> Option<String> {
        let root = self.model.search_root()?;
        let folder = self
            .model
            .position()
            .and_then(|position| self.model.rows.get(position))
            .map_or(root, |row| row.entry.directory());
        Some(folder.to_owned())
    }
}
