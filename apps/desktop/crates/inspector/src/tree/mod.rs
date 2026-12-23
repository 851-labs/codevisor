mod edit;
mod keys;
mod model;
mod picker;
mod view;

use crate::{FileRoute, InspectorEvent, paths};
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
    model: Model,
    search: Entity<InputState>,
    field: Entity<InputState>,
    form: Option<Edit>,
    focus: FocusHandle,
    scroll: UniformListScrollHandle,
    loading: HashMap<String, Task<()>>,
    requests: Arc<Semaphore>,
    query_task: Option<Task<()>>,
    busy: bool,
    message: Option<String>,
    typed: TypeSelect,
    picker: Option<picker::Picker>,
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
            busy: false,
            message: None,
            typed: TypeSelect::default(),
            picker: None,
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

    pub fn focus_search(&self, window: &mut Window, cx: &mut App) {
        self.search.update(cx, |input, cx| input.focus(window, cx));
    }

    pub fn refresh(&mut self, cx: &mut Context<Self>) {
        if self.model.root.is_empty() {
            return;
        }
        self.loading.clear();
        self.message = None;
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
            move |this, result, _| {
                this.loading.remove(&path);
                match result {
                    Ok(listing) => this.model.list(path, listing),
                    Err(err) => {
                        this.model.open.remove(&path);
                        this.model.rebuild();
                        this.message = Some(err.to_string());
                    }
                }
                if !this.model.searching {
                    this.update_picker();
                }
            },
        );
        self.loading.insert(key, task);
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
        if !self.model.open.remove(&path) {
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
