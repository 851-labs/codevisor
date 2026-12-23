mod add;
mod choices;
mod location;
mod navigation;
mod recent;
mod view;

use std::rc::Rc;

use desktop_core::Client;
use desktop_ui::run_in;
use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable, Pixels, Point, Task, Window,
    prelude::*,
};
use gpui_component::input::InputState;

use crate::{
    ManageProjects, PickerTarget, ProjectDirectory, ProjectEvent, ProjectPreferences, Selection,
    catalog::{Catalog, Project},
    setup::Draft,
    widgets::{field, focus},
};
use add::AddProject;
use choices::Choices;
use location::RunLocation;

pub struct ProjectPicker {
    client: Client,
    machine: Option<String>,
    entry: Entry,
    page: Page,
    opening_focus: FocusHandle,
    search: Entity<InputState>,
    choices: Choices,
    catalog: Rc<Catalog>,
    loading: Option<Task<()>>,
    error: Option<String>,
    parked_pointer: Option<Point<Pixels>>,
}

enum Entry {
    Combined,
    AddProject,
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
            Self::AddProject => None,
        }
    }
}

enum Page {
    Opening,
    Projects,
    Add(Entity<AddProject>),
    Location(Entity<RunLocation>),
}

pub(crate) enum AddEvent {
    Cancel,
    ReloadProjects,
    Added(Project),
}

impl EventEmitter<ProjectEvent> for ProjectPicker {}
impl EventEmitter<ManageProjects> for ProjectPicker {}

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
            Entry::AddProject,
            window,
            cx,
        )
    }

    fn combined(&self) -> bool {
        matches!(self.entry, Entry::Combined)
    }

    pub fn directory(&self, selection: &Selection) -> Option<ProjectDirectory> {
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
        crate::menu::install(cx);
        let search = field("Search projects", window, cx);
        cx.subscribe_in(&search, window, Self::on_input).detach();
        let opening_focus = cx.focus_handle();
        let page = if !entry.shows_projects() {
            window.focus(&opening_focus, cx);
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
        let mut picker = Self {
            client,
            machine,
            entry,
            page,
            opening_focus,
            search,
            choices,
            catalog,
            loading: None,
            error: None,
            parked_pointer: None,
        };
        picker.reload(window, cx);
        if matches!(picker.entry, Entry::AddProject) {
            picker.add(window, cx);
        }
        picker
    }

    fn reload(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let client = self.client.clone();
        let machine = self.machine.clone();
        let ordered = self.entry.shows_projects();
        self.error = None;
        self.loading = Some(run_in(
            window,
            cx,
            async move {
                if let (Some(machine), false) = (&machine, ordered) {
                    Catalog::load_projects(&client, machine).await
                } else {
                    Catalog::load(&client, machine.as_deref()).await
                }
            },
            |this, result, window, cx| {
                this.loading = None;
                match result {
                    Ok(catalog) => this.loaded(catalog, window, cx),
                    Err(err) => this.error = Some(err.to_string()),
                }
                if let Page::Add(add) = &this.page {
                    add.update(cx, |add, cx| {
                        let result = match &this.error {
                            Some(message) => Err(message.clone()),
                            None => Ok(this.catalog.clone()),
                        };
                        add.catalog_loaded(result, cx);
                    });
                }
            },
        ));
        cx.notify();
    }

    fn loaded(&mut self, catalog: Catalog, window: &mut Window, cx: &mut Context<Self>) {
        self.catalog = Rc::new(catalog);
        if let Entry::Menu(PickerTarget::RunLocation(selection)) = &self.entry {
            match Draft::for_selection(&self.catalog, selection) {
                Ok(draft) => self.use_project(draft, window, cx),
                Err(err) => self.error = Some(err.to_string()),
            }
        } else if self.entry.shows_projects() {
            self.reindex(cx);
        }
    }

    fn machine(&self) -> &str {
        self.machine
            .as_deref()
            .or_else(|| self.catalog.projects.first().and_then(Project::machine))
            .unwrap_or_else(|| self.client.base_url())
    }

    fn reindex(&mut self, cx: &App) {
        let prefs = cx.global::<ProjectPreferences>();
        let current = self.entry.current(self.machine(), prefs);
        let mut choices = Choices::new(
            &self.catalog,
            self.machine(),
            current,
            prefs,
            &self.search.read(cx).value(),
        );
        if let Some(index) = self.choices.matches.active() {
            choices.restore(&self.choices.rows[index].key);
        }
        self.choices = choices;
    }
}

impl Focusable for ProjectPicker {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        match &self.page {
            Page::Opening => self.opening_focus.clone(),
            Page::Projects => self.search.focus_handle(cx),
            Page::Add(add) => add.focus_handle(cx),
            Page::Location(location) => location.focus_handle(cx),
        }
    }
}
