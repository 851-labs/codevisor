mod changes;
mod download;
mod drag;
mod edit;
mod entry;
mod keys;
mod menu;
mod model;
mod picker;
mod removal;
mod scope;
mod view;

use crate::{FileRoute, InspectorEvent, paths};
use changes::Change;
use desktop_core::{Client, segment};
use desktop_ui::run;
use edit::Edit;
use gpui::{prelude::*, *};
use gpui_component::input::{InputEvent, InputState};
use keys::{Open, TypeSelect};
use model::{Entry, Listing, Model};
use std::{collections::HashMap, sync::Arc, time::Duration};
use tokio::sync::Semaphore;

pub(super) struct Tree {
    client: Client,
    file_source: Arc<Client>,
    model: Model,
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
    downloading: Option<String>,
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
                    this.activate(0, Open::Keep, cx);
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
            file_source: Arc::new(client.clone()),
            client,
            model: Model::new(root),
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
            downloading: None,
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

    pub fn compact(mut self) -> Self {
        self.compact = true;
        self
    }

    pub fn focus_search(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.show_search = true;
        cx.notify();
        self.search.update(cx, |input, cx| input.focus(window, cx));
    }

    pub fn refresh_when_idle(&mut self, cx: &mut Context<Self>) -> bool {
        if self.busy
            || self.form.is_some()
            || self.query_task.is_some()
            || !self.loading.is_empty()
            || self.model.searching
            || self.message.is_some()
        {
            return false;
        }
        self.refresh(cx);
        true
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        if self.model.root.is_empty() {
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
        if self.loading.contains_key(&path) {
            return;
        }
        let url = format!("{}&showHidden=true", paths::fs("entries", &path));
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

    fn search(&mut self, cx: &mut Context<Self>) {
        self.query_task = None;
        self.message = None;
        let query = self.search.read(cx).value();
        let query = query.trim();
        if query.is_empty() || self.model.root.is_empty() {
            self.model.search(None);
            self.update_picker();
            cx.notify();
            return;
        }
        self.model.search(Some(Vec::new()));
        self.update_picker();
        let url = format!(
            "{}&query={}",
            paths::fs("search", &self.model.root),
            segment(query)
        );
        let client = self.client.clone();
        self.query_task = Some(run(
            cx,
            async move {
                tokio::time::sleep(Duration::from_millis(200)).await;
                client.get::<Listing>(&url).await
            },
            |this, result, _| {
                this.query_task = None;
                match result {
                    Ok(listing) => {
                        if listing.truncated || listing.skipped_directories > 0 {
                            this.message = Some("Partial results. Narrow your search.".into());
                        }
                        this.model.search(Some(listing.entries));
                        this.update_picker();
                        this.scroll.scroll_to_item(0, ScrollStrategy::Top);
                    }
                    Err(error) => this.message = Some(error.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn toggle(&mut self, path: String, cx: &mut Context<Self>) {
        if self.model.open.remove(&path) {
            self.loading.remove(&path);
        } else {
            self.model.open.insert(path.clone());
            self.load(path, cx);
        }
        self.model.rebuild();
        cx.notify();
    }

    fn activate(&mut self, index: usize, open: Open, cx: &mut Context<Self>) {
        let Some(row) = self.model.rows.get(index) else {
            return;
        };
        let entry = row.entry.clone();
        if entry.is_directory {
            self.toggle(entry.path.clone(), cx);
        } else {
            match open {
                Open::Preview => cx.emit(FileRoute::Preview(entry.path.clone())),
                Open::Keep => cx.emit(InspectorEvent::OpenFile(entry.path.clone())),
            }
        }
        cx.notify();
    }

    fn current(&self) -> Option<Arc<Entry>> {
        Some(self.model.rows.get(self.model.position()?)?.entry.clone())
    }

    fn folder(&self) -> String {
        self.current()
            .map(|e| e.directory().to_owned())
            .unwrap_or_else(|| self.model.root.clone())
    }
}
