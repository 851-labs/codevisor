mod add;
mod location;

use std::{ops::Range, rc::Rc};

use desktop_core::Client;
use desktop_ui::{column, icon, row, run};
use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable, KeyDownEvent, Render, Role, Task,
    Window, div, prelude::*, px, uniform_list,
};
use gpui_component::{
    ActiveTheme as _, Disableable as _,
    input::{InputEvent, InputState},
    scroll::Scrollbar,
};
use gpui_kit_assets::IconName;

use crate::{
    ProjectEvent,
    catalog::{Catalog, Project},
    setup::Draft,
    widgets::*,
};
use add::AddProject;
use location::RunLocation;

pub struct ProjectPicker {
    client: Client,
    page: Page,
    search: Entity<InputState>,
    matches: Matches,
    catalog: Rc<Catalog>,
    loading: Option<Task<()>>,
    error: Option<String>,
}

enum Page {
    Projects,
    Add(Entity<AddProject>),
    Location(Entity<RunLocation>),
}

pub(crate) enum AddEvent {
    Cancel,
    Added(Project),
}

impl EventEmitter<ProjectEvent> for ProjectPicker {}

impl ProjectPicker {
    pub fn new(client: Client, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let search = field("Search projects", window, cx);
        cx.subscribe_in(&search, window, Self::on_input).detach();
        focus(&search, window, cx);
        let mut picker = Self {
            client,
            page: Page::Projects,
            search,
            matches: Matches::new(["No project".into()], ""),
            catalog: Rc::default(),
            loading: None,
            error: None,
        };
        picker.reload(cx);
        picker
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        let client = self.client.clone();
        self.error = None;
        self.loading = Some(run(
            cx,
            async move { Catalog::load(&client).await },
            |this, result, cx| {
                this.loading = None;
                match result {
                    Ok(catalog) => {
                        this.catalog = Rc::new(catalog);
                        this.reindex(cx);
                    }
                    Err(err) => this.error = Some(err.to_string()),
                }
                if let Page::Add(add) = &this.page {
                    add.update(cx, |add, cx| add.catalog_ready(this.catalog.clone(), cx));
                }
            },
        ));
        cx.notify();
    }

    fn reindex(&mut self, cx: &App) {
        let keys = self.catalog.projects.iter().map(|p| {
            format!(
                "{} {} {}",
                p.name,
                p.path(),
                p.repo_key.as_deref().unwrap_or_default()
            )
        });
        self.matches = Matches::new(
            std::iter::once("No project".into()).chain(keys),
            &self.search.read(cx).value(),
        );
    }

    fn on_input(
        &mut self,
        input: &Entity<InputState>,
        event: &InputEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if !matches!(self.page, Page::Projects) {
            return;
        }
        match event {
            InputEvent::Change => {
                self.matches.filter(&input.read(cx).value());
                cx.notify();
            }
            InputEvent::PressEnter { .. } => {
                if let Some(index) = self.matches.active() {
                    self.pick(index, window, cx);
                }
            }
            _ => {}
        }
    }

    fn on_key(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        if event.keystroke.modifiers.modified() || self.search.read(cx).is_composing() {
            return;
        }
        match event.keystroke.key.as_str() {
            "escape" => cx.emit(ProjectEvent::Close),
            "up" | "down" => {
                self.matches.navigate(event.keystroke.key == "down");
                cx.notify();
            }
            "enter" => {} // InputEvent::PressEnter owns confirmation.
            _ => return,
        }
        cx.stop_propagation();
    }

    fn pick(&mut self, index: usize, window: &mut Window, cx: &mut Context<Self>) {
        if index == 0 {
            cx.emit(ProjectEvent::Selected(None));
        } else if let Some(project) = self.catalog.projects.get(index - 1) {
            self.use_project(project.clone(), window, cx);
        }
    }

    fn use_project(&mut self, project: Project, window: &mut Window, cx: &mut Context<Self>) {
        let draft = Draft::new(project);
        if !draft.project.is_git() {
            cx.emit(ProjectEvent::Selected(Some(draft.selection())));
            return;
        }

        let location = cx.new(|cx| RunLocation::new(self.client.clone(), draft, window, cx));
        cx.subscribe_in(
            &location,
            window,
            |this, _, event: &ProjectEvent, window, cx| match event {
                ProjectEvent::Close => this.show_list(window, cx),
                _ => cx.emit(event.clone()),
            },
        )
        .detach();
        self.page = Page::Location(location);
        cx.notify();
    }

    fn add(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let add = cx.new(|cx| {
            AddProject::new(
                self.client.clone(),
                self.loading.is_none().then(|| self.catalog.clone()),
                window,
                cx,
            )
        });
        cx.subscribe_in(
            &add,
            window,
            |this, _, event: &AddEvent, window, cx| match event {
                AddEvent::Cancel => this.show_list(window, cx),
                AddEvent::Added(project) => {
                    if this.loading.is_some() {
                        this.reload(cx);
                    }
                    this.page = Page::Projects;
                    Rc::make_mut(&mut this.catalog).adopt(project);
                    this.reindex(cx);
                    cx.emit(ProjectEvent::Changed);
                    this.use_project(project.clone(), window, cx);
                }
            },
        )
        .detach();
        self.page = Page::Add(add);
        cx.notify();
    }

    fn show_list(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.page = Page::Projects;
        focus(&self.search, window, cx);
        cx.notify();
    }

    fn project_row(&self, index: usize, cx: &Context<Self>) -> impl IntoElement + use<> {
        let project = index
            .checked_sub(1)
            .and_then(|i| self.catalog.projects.get(i));
        let (name, path, image) = match project {
            None => ("No project", "", IconName::Folders),
            Some(project) => (project.name.as_str(), project.path(), IconName::Folder),
        };
        let label = if path.is_empty() {
            name.into()
        } else {
            format!("{name}  {path}")
        };
        option_row(
            ("project", index),
            px(32.),
            label,
            self.matches.active() == Some(index),
            cx,
        )
        .child(icon(image, 15.).text_color(cx.theme().muted_foreground))
        .child(div().min_w_0().truncate().child(name.to_owned()))
        .child(div().flex_1())
        .when(!path.is_empty(), |item| {
            item.child(
                caption(path.to_owned(), cx)
                    .max_w(gpui::relative(0.52))
                    .truncate(),
            )
        })
        .when(project.is_some_and(Project::is_git), |item| {
            item.child(icon(IconName::ChevronRight, 12.).text_color(cx.theme().muted_foreground))
        })
        .on_click(cx.listener(move |this, _, window, cx| this.pick(index, window, cx)))
    }

    fn list(&self, cx: &Context<Self>) -> impl IntoElement {
        let count = self.matches.len();

        let list = uniform_list(
            "project-list",
            count,
            cx.processor(|this, range: Range<usize>, _, cx| {
                range
                    .filter_map(|index| this.matches.row(index))
                    .map(|index| this.project_row(index, cx))
                    .collect()
            }),
        )
        .track_scroll(&self.matches.scroll)
        .size_full();

        column()
            .relative()
            .id("project-results")
            .role(Role::ListBox)
            .aria_label("Projects")
            .w_full()
            .flex_1()
            .min_h_0()
            .overflow_hidden()
            .justify_center()
            .when(count > 0, |view| {
                view.child(list)
                    .child(Scrollbar::vertical(&self.matches.scroll))
            })
            .when(count == 0 && self.loading.is_none(), |view| {
                view.child(caption("No matching projects", cx).text_center())
            })
    }

    fn projects(&self, cx: &Context<Self>) -> impl IntoElement {
        sheet()
            .capture_key_down(cx.listener(Self::on_key))
            .child(
                row().justify_between().child(heading("Projects")).child(
                    tool("reload-projects", IconName::RefreshCw, "Reload Projects")
                        .disabled(self.loading.is_some())
                        .on_click(cx.listener(|this, _, _, cx| this.reload(cx))),
                ),
            )
            .child(search(&self.search, cx).aria_label("Search projects"))
            .child(self.list(cx))
            .when(self.loading.is_some(), |view| {
                view.child(spinner("Loading projects…", cx))
            })
            .when_some(self.error.as_ref(), |view, message| {
                view.child(error(message, cx))
            })
            .child(
                row()
                    .justify_between()
                    .pt(px(10.))
                    .border_t_1()
                    .border_color(cx.theme().border)
                    .child(
                        button("add-project", "Add Project…")
                            .icon(icon(IconName::Plus, 14.))
                            .on_click(cx.listener(|this, _, window, cx| this.add(window, cx))),
                    )
                    .child(
                        button("cancel", "Cancel")
                            .on_click(cx.listener(|_, _, _, cx| cx.emit(ProjectEvent::Close))),
                    ),
            )
    }
}

impl Focusable for ProjectPicker {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        match &self.page {
            Page::Projects => self.search.focus_handle(cx),
            Page::Add(add) => add.focus_handle(cx),
            Page::Location(location) => location.focus_handle(cx),
        }
    }
}

impl Render for ProjectPicker {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        match &self.page {
            Page::Projects => self.projects(cx).into_any_element(),
            Page::Add(add) => add.clone().into_any_element(),
            Page::Location(location) => location.clone().into_any_element(),
        }
    }
}
