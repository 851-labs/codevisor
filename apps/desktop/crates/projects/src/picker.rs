pub(crate) mod add;
mod checkout;
mod choices;
#[cfg(feature = "ui-frames")]
mod frame;
mod loading;
mod location;
mod navigation;
mod recent;
mod view;

use std::rc::Rc;

use desktop_core::{Client, ConnectionId};
use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable, Pixels, Point, Task, Window,
    prelude::*,
};
use gpui_component::input::InputState;

use crate::{
    AddProjectTarget, ManageProjects, MissingCheckout, PickerTarget, ProjectDirectory,
    ProjectEvent, ProjectPreferences, Selection,
    catalog::{Catalog, Project},
    git::CloneSheet,
    routes::{Route, Routes},
    widgets::{field, focus},
};
use add::AddProject;
use choices::Choices;
use location::RunLocation;

const FULL_WIDTH: f32 = 480.;
const FULL_HEIGHT: f32 = 450.;

pub struct ProjectPicker {
    routes: Routes,
    pending: Option<MissingCheckout>,
    entry: Entry,
    page: Page,
    opening_focus: FocusHandle,
    search: Entity<InputState>,
    choices: Choices,
    catalog: Rc<Catalog>,
    loading: Option<Task<()>>,
    peers: Peers,
    error: Option<String>,
    parked_pointer: Option<Point<Pixels>>,
}

enum Entry {
    Combined,
    AddProject { added_id: Option<String> },
    Checkout(MissingCheckout),
    PendingLocation(MissingCheckout),
    Menu(PickerTarget),
}

impl Entry {
    fn shows_projects(&self) -> bool {
        matches!(self, Self::Combined | Self::Menu(PickerTarget::Projects(_)))
    }

    fn current<'a>(
        &'a self,
        machine: &str,
        prefs: &'a ProjectPreferences,
    ) -> Option<&'a Selection> {
        match self {
            Self::Combined => prefs.last_selection(machine),
            Self::Menu(target) => target.selection(),
            Self::AddProject { .. } | Self::Checkout(_) | Self::PendingLocation(_) => None,
        }
    }
}

enum Page {
    Opening,
    Preparing(Box<crate::setup::Draft>),
    Projects,
    Add(Entity<AddProject>),
    Checkout(Entity<CloneSheet>),
    Location(Entity<RunLocation>),
}

enum Peers {
    Unloaded,
    Loading { _task: Task<()> },
    Loaded { partial: bool },
}

pub(crate) enum AddEvent {
    Cancel,
    ReloadProjects,
    Target(Route),
    Added(Project),
}

impl EventEmitter<ProjectEvent> for ProjectPicker {}
impl EventEmitter<ManageProjects> for ProjectPicker {}
impl EventEmitter<MissingCheckout> for ProjectPicker {}
impl EventEmitter<AddProjectTarget> for ProjectPicker {}

impl ProjectPicker {
    pub fn new(client: Client, window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self::build(client, None, Entry::Combined, window, cx)
    }

    pub fn open(
        client: Client,
        machine: &str,
        target: PickerTarget,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::build(
            client,
            Some(machine.to_owned()),
            Entry::Menu(target),
            window,
            cx,
        )
    }

    pub fn add_project(
        client: Client,
        machine: &str,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::build(
            client,
            Some(machine.to_owned()),
            Entry::AddProject { added_id: None },
            window,
            cx,
        )
    }

    pub fn preferred_size(&self, cx: &App) -> (f32, Option<f32>) {
        if let Page::Add(add) = &self.page
            && let Some(width) = add.read(cx).fitting_width()
        {
            return (width, None);
        }
        (FULL_WIDTH, Some(FULL_HEIGHT))
    }

    pub fn preferred_height(&self, cx: &App) -> Option<f32> {
        self.preferred_size(cx).1
    }

    pub fn checkout(
        client: Client,
        missing: MissingCheckout,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::build(
            client,
            Some(missing.machine_id.clone()),
            Entry::Checkout(missing),
            window,
            cx,
        )
    }

    pub fn pending_location(
        client: Client,
        missing: MissingCheckout,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::build(
            client,
            Some(missing.machine_id.clone()),
            Entry::PendingLocation(missing),
            window,
            cx,
        )
    }

    pub fn set_routes(
        &mut self,
        routes: Vec<(String, String, Client)>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let before = self.routes.current.clone();
        if !self.routes.replace(routes) {
            return;
        }
        if !self.routes.current.live() {
            self.unavailable(window, cx);
            return;
        }
        if before.same(&self.routes.current) {
            if self.entry.shows_projects() {
                self.peers = Peers::Unloaded;
                Rc::make_mut(&mut self.catalog).clear_peers();
                self.reindex(cx);
            }
            match &self.page {
                Page::Projects => {
                    self.load_peers(window, cx);
                    cx.notify();
                    return;
                }
                Page::Add(add) => {
                    add.update(cx, |add, cx| add.set_targets(self.routes.choices(), cx));
                    return;
                }
                Page::Checkout(sheet) if sheet.read(cx).connected() => return,
                Page::Checkout(_) => return self.unavailable(window, cx),
                _ => {}
            }
        }
        self.reset(window, cx);
    }

    pub fn set_missing_checkout(
        &mut self,
        missing: Option<&MissingCheckout>,
        cx: &mut Context<Self>,
    ) {
        let missing = missing.filter(|m| m.machine_id == self.machine_id());
        if self.entry.shows_projects() && self.pending.as_ref() != missing {
            self.pending = missing.cloned();
            self.reindex(cx);
            cx.notify();
        }
    }

    pub fn added_project_id(&self) -> Option<&str> {
        match &self.entry {
            Entry::AddProject { added_id } if self.routes.current.live() => added_id.as_deref(),
            _ => None,
        }
    }

    fn combined(&self) -> bool {
        matches!(self.entry, Entry::Combined)
    }

    pub fn directory(&self, selection: &Selection) -> Option<ProjectDirectory> {
        if !self.routes.current.live() {
            return None;
        }
        self.catalog
            .project(&selection.id)
            .map(ProjectDirectory::from)
    }

    fn build(
        client: Client,
        machine: Option<String>,
        entry: Entry,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let mut picker = Self::unloaded(client, machine, entry, window, cx);
        if matches!(picker.entry, Entry::Checkout(_)) {
            picker.error = Some("Waiting for verified machines.".into());
        } else {
            picker.reload(window, cx);
            if matches!(picker.entry, Entry::AddProject { .. }) {
                picker.add(window, cx);
            }
        }
        picker
    }

    fn unloaded(
        client: Client,
        machine: Option<String>,
        entry: Entry,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        crate::menu::install(cx);
        let search = field("Search", window, cx);
        cx.subscribe_in(&search, window, Self::on_input).detach();
        let opening_focus = cx.focus_handle();
        let page = if !entry.shows_projects() {
            if !matches!(entry, Entry::Checkout(_)) {
                window.focus(&opening_focus, cx);
            }
            Page::Opening
        } else {
            focus(&search, window, cx);
            Page::Projects
        };
        let catalog = Rc::new(Catalog::default());
        if cx.try_global::<ProjectPreferences>().is_none() {
            cx.set_global(ProjectPreferences::default());
        }
        let prefs = cx.global::<ProjectPreferences>();
        let source = machine.as_deref().unwrap_or_else(|| client.base_url());
        let choices = Choices::new(&catalog, source, entry.current(source, prefs), prefs, "");
        Self {
            routes: Routes::new(client, machine),
            pending: None,
            entry,
            page,
            opening_focus,
            search,
            choices,
            catalog,
            loading: None,
            peers: Peers::Unloaded,
            error: None,
            parked_pointer: None,
        }
    }

    pub fn machine_id(&self) -> &str {
        let target = &self.routes.current;
        target
            .server_id()
            .or_else(|| self.catalog.projects.first().and_then(Project::machine))
            .unwrap_or_else(|| target.client.base_url())
    }

    pub fn connection_id(&self) -> Option<ConnectionId> {
        self.routes
            .current
            .checked()
            .ok()
            .map(Client::connection_id)
    }

    fn reindex(&mut self, cx: &App) {
        let prefs = cx.global::<ProjectPreferences>();
        let current = self.entry.current(self.machine_id(), prefs);
        let mut choices = Choices::new(
            &self.catalog,
            self.machine_id(),
            current,
            prefs,
            &self.search.read(cx).value(),
        );
        if let Some(missing) = &self.pending {
            choices.mark_missing(missing);
        }
        if let Some(index) = self.choices.matches.active() {
            choices.restore(&self.choices.rows[index].key);
        }
        self.choices = choices;
    }
}

impl Focusable for ProjectPicker {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        match &self.page {
            Page::Opening | Page::Preparing(_) => self.opening_focus.clone(),
            Page::Projects => self.search.focus_handle(cx),
            Page::Add(add) => add.focus_handle(cx),
            Page::Checkout(sheet) => sheet.focus_handle(cx),
            Page::Location(location) => location.focus_handle(cx),
        }
    }
}
