mod view;

use std::rc::Rc;

use desktop_core::Client;
use desktop_ui::run;
use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable, KeyDownEvent, PathPromptOptions,
    ScrollHandle, Task, Window, prelude::*,
};

use super::{
    AddEvent,
    recent::{Cache, Folders, Retry},
};
use crate::{
    browser::{Browser, FolderEvent},
    catalog::{self, Catalog},
    git::CloneSheet,
};

pub(super) struct AddProject {
    client: Client,
    machine: Option<String>,
    catalog: Option<Rc<Catalog>>,
    catalog_error: Option<String>,
    focus: FocusHandle,
    scroll: ScrollHandle,
    recent: Folders,
    loading: Option<Task<()>>,
    load_error: Option<String>,
    adding: Option<Task<()>>,
    add_error: Option<String>,
    page: Page,
}

enum Page {
    Recent,
    Browse(Entity<Browser>),
    Git(Entity<CloneSheet>),
}

impl EventEmitter<AddEvent> for AddProject {}

impl AddProject {
    pub fn new(
        client: Client,
        machine: Option<String>,
        catalog: Option<Rc<Catalog>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        let mut recent = Folders::default();
        if let Some(machine) = &machine
            && let Some(cached) = cx
                .try_global::<Cache>()
                .and_then(|cache| cache.folders(machine))
        {
            recent.replace(cached, catalog.as_deref());
        }
        let mut add = Self {
            client,
            machine,
            catalog,
            catalog_error: None,
            focus,
            scroll: ScrollHandle::new(),
            recent,
            loading: None,
            load_error: None,
            adding: None,
            add_error: None,
            page: Page::Recent,
        };
        add.load(cx);
        add
    }

    pub(super) fn catalog_loaded(
        &mut self,
        result: Result<Rc<Catalog>, String>,
        cx: &mut Context<Self>,
    ) {
        let catalog = match result {
            Ok(catalog) => catalog,
            Err(message) => {
                self.catalog_error = Some(message);
                self.catalog = None;
                cx.notify();
                return;
            }
        };
        self.catalog_error = None;
        if self.machine.is_none() {
            self.machine = catalog
                .projects
                .first()
                .and_then(|p| p.machine())
                .map(str::to_owned);
        }
        self.recent.filter(&catalog);
        self.catalog = Some(catalog);
        cx.notify();
    }

    fn retry(&self) -> Option<(Retry, &str)> {
        self.recent
            .retry(self.catalog_error.as_deref(), self.load_error.as_deref())
    }

    fn confirm(&mut self, cx: &mut Context<Self>) {
        match self.retry() {
            Some((Retry::Projects, _)) => {
                self.catalog_error = None;
                cx.emit(AddEvent::ReloadProjects);
                cx.notify();
            }
            Some((Retry::Folders, _)) => self.load(cx),
            None => self.add(cx),
        }
    }

    fn load(&mut self, cx: &mut Context<Self>) {
        self.load_error = None;
        let client = self.client.clone();
        self.loading = Some(run(
            cx,
            async move { catalog::recommendations(&client).await },
            |this, result, cx| {
                this.loading = None;
                match result {
                    Ok(recent) => {
                        if let Some(machine) = &this.machine {
                            cx.default_global::<Cache>().record(machine, &recent);
                        }
                        this.recent.replace(recent, this.catalog.as_deref());
                    }
                    Err(err) => this.load_error = Some(err.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn show_recent(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.page = Page::Recent;
        window.focus(&self.focus, cx);
        cx.notify();
    }

    fn browse(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let browser = cx.new(|cx| Browser::new(self.client.clone(), window, cx));
        cx.subscribe_in(
            &browser,
            window,
            |this, _, event: &FolderEvent, window, cx| {
                this.show_recent(window, cx);
                if let FolderEvent::Choose(path) = event {
                    this.add_folder(path.clone(), cx);
                }
            },
        )
        .detach();
        self.page = Page::Browse(browser);
        cx.notify();
    }

    fn choose_folder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.client.is_remote() {
            self.browse(window, cx);
            return;
        }
        let dialog = cx.prompt_for_paths(PathPromptOptions {
            files: false,
            directories: true,
            multiple: false,
            prompt: Some("Add Project".into()),
        });
        self.adding = Some(cx.spawn_in(window, async move |weak, cx| {
            let result = dialog.await;
            let _ = cx.update(|window, cx| {
                let _ = weak.update(cx, |this, cx| {
                    this.adding = None;
                    window.focus(&this.focus, cx);
                    match result {
                        Ok(Ok(Some(paths))) => {
                            if let Some(path) = paths.first().and_then(|path| path.to_str()) {
                                this.add_folder(path.to_owned(), cx);
                            } else {
                                this.add_error =
                                    Some("The folder path cannot be sent to this machine.".into());
                            }
                        }
                        Ok(Ok(None)) => {}
                        _ => this.browse(window, cx),
                    }
                    cx.notify();
                });
            });
        }));
        cx.notify();
    }

    fn clone_repository(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let sheet = cx.new(|cx| CloneSheet::new(self.client.clone(), window, cx));
        cx.subscribe_in(&sheet, window, |this, _, event: &AddEvent, window, cx| {
            this.show_recent(window, cx);
            if let AddEvent::Added(project) = event {
                match project.clone().added(this.machine.as_deref(), None) {
                    Ok(project) => cx.emit(AddEvent::Added(project)),
                    Err(err) => this.add_error = Some(err.to_string()),
                }
            }
        })
        .detach();
        self.page = Page::Git(sheet);
        cx.notify();
    }

    fn add(&mut self, cx: &mut Context<Self>) {
        if self.adding.is_some() || self.catalog.is_none() {
            return;
        }
        let Some(path) = self.recent.selected() else {
            return;
        };
        self.add_folder(path.to_owned(), cx);
    }

    fn add_folder(&mut self, path: String, cx: &mut Context<Self>) {
        if self.adding.is_some() {
            return;
        }
        if let Some(project) = self
            .catalog
            .as_ref()
            .and_then(|catalog| catalog.at_path(&path))
        {
            cx.emit(AddEvent::Added(project.clone()));
            return;
        }
        let client = self.client.clone();
        let machine = self.machine.clone();
        self.add_error = None;
        self.adding = Some(run(
            cx,
            async move { catalog::add_folder(&client, machine.as_deref(), &path).await },
            |this, result, cx| {
                this.adding = None;
                match result {
                    Ok(project) => cx.emit(AddEvent::Added(project)),
                    Err(err) => this.add_error = Some(err.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn on_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if event.keystroke.modifiers.modified() || self.adding.is_some() {
            return;
        }
        match event.keystroke.key.as_str() {
            "escape" => cx.emit(AddEvent::Cancel),
            "enter" if !event.is_held && self.focus.is_focused(window) => self.confirm(cx),
            key if self.focus.is_focused(window) && self.retry().is_none() => {
                let Some(index) = self.recent.navigate(key) else {
                    return;
                };
                self.add_error = None;
                self.scroll.scroll_to_item(index);
                cx.notify();
            }
            _ => return,
        }
        cx.stop_propagation();
    }
}

impl Focusable for AddProject {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        match &self.page {
            Page::Recent => self.focus.clone(),
            Page::Browse(browser) => browser.focus_handle(cx),
            Page::Git(sheet) => sheet.focus_handle(cx),
        }
    }
}
