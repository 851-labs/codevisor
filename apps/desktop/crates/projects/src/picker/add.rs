#[cfg(all(debug_assertions, feature = "ui-frames"))]
pub(crate) mod frame;
mod grid;
#[cfg(all(test, feature = "ui-frames"))]
mod tests;
mod view;

use std::rc::Rc;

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
    routes::Route,
};

pub(super) struct AddProject {
    target: Route,
    targets: Vec<Route>,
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
        target: Route,
        targets: Vec<Route>,
        catalog: Option<Rc<Catalog>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut add = Self::from_cache(target, targets, catalog, window, cx);
        add.load(cx);
        add
    }

    fn from_cache(
        target: Route,
        targets: Vec<Route>,
        catalog: Option<Rc<Catalog>>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        let mut recent = Folders::default();
        if let Some(cached) = cx
            .try_global::<Cache>()
            .and_then(|cache| cache.folders(&target))
        {
            recent.replace(cached, catalog.as_deref());
        }
        Self {
            target,
            targets,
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
        }
    }

    pub(super) fn set_targets(&mut self, targets: Vec<Route>, cx: &mut Context<Self>) {
        self.targets = targets;
        cx.notify();
    }

    pub(super) fn is_recent(&self) -> bool {
        matches!(self.page, Page::Recent)
    }

    pub(super) fn fitting_width(&self) -> Option<f32> {
        match &self.page {
            Page::Recent => Some(super::FULL_WIDTH),
            Page::Git(_) => Some(CloneSheet::PICKER_WIDTH),
            Page::Browse(_) => None,
        }
    }

    pub(super) fn ready_for_action(&self) -> bool {
        self.target.live() && self.adding.is_none() && self.is_recent()
    }

    fn select_target(&self, route: &Route, cx: &mut Context<Self>) {
        if self.ready_for_action() && route.live() && !route.same(&self.target) {
            cx.emit(AddEvent::Target(route.clone()));
        }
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
        if self.target.id.is_none() {
            self.target.id = catalog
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
        let route = self.target.clone();
        self.loading = Some(run(
            cx,
            async move { catalog::recommendations(route.verified().await?).await },
            |this, result, cx| {
                this.loading = None;
                if !this.target.live() {
                    return;
                }
                match result {
                    Ok(recent) => {
                        cx.default_global::<Cache>().record(&this.target, &recent);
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

    fn browse(&mut self, start: &str, window: &mut Window, cx: &mut Context<Self>) {
        let browser = cx.new(|cx| Browser::new(self.target.clone(), start, window, cx));
        cx.subscribe_in(
            &browser,
            window,
            |this, sender, event: &FolderEvent, window, cx| {
                if !matches!(&this.page, Page::Browse(page) if page == sender)
                    || !this.target.live()
                {
                    return;
                }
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

    fn can_choose_folder(&self) -> bool {
        self.ready_for_action() && self.target.allows_folder_picker(self.catalog.is_some())
    }

    fn choose_folder(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_choose_folder() {
            return;
        }
        if self.target.client.is_remote() || self.target.client.verified_server_id().is_none() {
            self.browse("/", window, cx);
            return;
        }
        let target = self.target.clone();
        self.add_error = None;
        self.adding = Some(desktop_ui::run_in(
            window,
            cx,
            async move { target.checked()?.verified_machine().await },
            |this, result, window, cx| {
                this.adding = None;
                if !this.can_choose_folder() {
                    return;
                }
                match result {
                    Ok(host) if this.target.native_folders(&host) => this.native_dialog(window, cx),
                    Ok(_) => this.browse("/", window, cx),
                    Err(_) => {
                        this.add_error =
                            Some("Couldn’t verify this machine. Reconnect or try again.".into())
                    }
                }
            },
        ));
        cx.notify();
    }

    fn native_dialog(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let dialog = desktop_ui::prompt_for_paths(
            cx,
            PathPromptOptions {
                files: false,
                directories: true,
                multiple: false,
                prompt: Some("Add Project".into()),
            },
        );
        self.adding = Some(cx.spawn_in(window, async move |weak, cx| {
            let result = dialog.await;
            let _ = cx.update(|window, cx| {
                let _ = weak.update(cx, |this, cx| {
                    this.adding = None;
                    if !this.ready_for_action() {
                        return;
                    }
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
                        _ => this.browse("~", window, cx),
                    }
                    cx.notify();
                });
            });
        }));
        cx.notify();
    }

    fn clone_repository(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.ready_for_action() {
            return;
        }
        let sheet =
            cx.new(|cx| CloneSheet::for_add_project(self.target.clone().into(), window, cx));
        cx.subscribe_in(
            &sheet,
            window,
            |this, sender, event: &AddEvent, window, cx| {
                if !matches!(&this.page, Page::Git(page) if page == sender) || !this.target.live() {
                    return;
                }
                this.show_recent(window, cx);
                if let AddEvent::Added(project) = event {
                    match project.clone().added(this.target.id.as_deref(), None) {
                        Ok(project) => cx.emit(AddEvent::Added(project)),
                        Err(err) => this.add_error = Some(err.to_string()),
                    }
                }
            },
        )
        .detach();
        self.page = Page::Git(sheet);
        cx.notify();
    }

    fn add(&mut self, cx: &mut Context<Self>) {
        if !self.ready_for_action() || self.catalog.is_none() {
            return;
        }
        let Some(path) = self.recent.selected() else {
            return;
        };
        self.add_folder(path.to_owned(), cx);
    }

    fn add_folder(&mut self, path: String, cx: &mut Context<Self>) {
        if !self.can_choose_folder() {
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
        let target = self.target.clone();
        self.add_error = None;
        self.adding = Some(run(
            cx,
            async move {
                let client = target.verified().await?;
                let project = catalog::add_folder(client, target.server_id(), &path).await?;
                target.checked()?;
                Ok(project)
            },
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
                let Some(index) = self.navigate(key) else {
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
