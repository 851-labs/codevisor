use super::{
    Project,
    clone::CloneRepository,
    folders::{Folder, Folders},
};
use crate::{
    editor::Route,
    search::{Choice, Kind, Picked, SearchMenu},
    sheet::{self, Sheet},
};
use desktop_ui::{column, icon, muted, row, run};
use gpui::{
    App, Context, DismissEvent, Div, Entity, EventEmitter, IntoElement, PathPromptOptions, Render,
    Role, Task, Window, div, prelude::*, px,
};
use gpui_component::{
    ActiveTheme, Disableable, Sizable,
    button::{Button, ButtonVariants},
    spinner::Spinner,
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashSet;

pub(crate) struct AddProject {
    target: Route,
    machines: Vec<Route>,
    menu: Option<Entity<SearchMenu>>,
    generation: u64,
    recent: Option<Vec<Recommendation>>,
    selection: Option<String>,
    loading: Option<Task<()>>,
    adding: bool,
    error: Option<String>,
}

#[derive(Deserialize)]
struct Recommendation {
    path: String,
    name: String,
}

pub(crate) struct Registered {
    pub machine: String,
    pub project: Project,
}

impl EventEmitter<Registered> for AddProject {}
impl EventEmitter<DismissEvent> for AddProject {}

impl Sheet for AddProject {
    const WIDTH: f32 = 480.;

    fn submit(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        if self.menu.is_none()
            && let Some(path) = self.selection.clone()
        {
            self.add(path, cx);
        }
    }

    fn cancel(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        if self.menu.take().is_some() {
            cx.notify();
        } else if !self.adding {
            cx.emit(DismissEvent);
        }
    }
}

impl AddProject {
    pub fn open(
        target: Route,
        peers: Vec<Route>,
        window: &mut Window,
        cx: &mut App,
    ) -> Entity<Self> {
        let view = cx.new(|cx| {
            let mut view = Self {
                machines: std::iter::once(target.clone()).chain(peers).collect(),
                target,
                menu: None,
                generation: 0,
                recent: None,
                selection: None,
                loading: None,
                adding: false,
                error: None,
            };
            view.load(cx);
            view
        });
        sheet::present(&view, window, cx);
        view
    }

    fn load(&mut self, cx: &mut Context<Self>) {
        if self.adding {
            return;
        }
        let target = self.target.clone();
        self.generation += 1;
        let generation = self.generation;
        self.selection = None;
        self.recent = None;
        self.error = None;
        self.loading = Some(run(
            cx,
            async move {
                let client = target.verified().await?;
                let (mut recent, projects) = tokio::try_join!(
                    client.get::<Vec<Recommendation>>("/v1/projects/recommendations?limit=12"),
                    client.get::<Vec<Project>>("/v1/projects"),
                )?;
                target.check()?;
                let registered: HashSet<_> = projects
                    .into_iter()
                    .filter_map(|p| p.on_machine(target.id()))
                    .flat_map(|p| p.locations)
                    .map(|l| l.folder_path)
                    .collect();
                recent.retain(|p| !registered.contains(&p.path));
                Ok(recent)
            },
            move |view, result, _| {
                if generation != view.generation {
                    return;
                }
                view.loading = None;
                match view.target.check().and(result) {
                    Ok(projects) => view.recent = Some(projects),
                    Err(error) => view.error = Some(error.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn header(&self, cx: &Context<Self>) -> Div {
        let title = row()
            .w_full()
            .justify_between()
            .gap(px(8.))
            .child(sheet::title("Add Project").text_left());
        if self.machines.len() == 1 {
            return title.child(muted(self.target.name().to_owned(), cx).truncate());
        }
        let button = Button::new("project-machine")
            .ghost()
            .small()
            .max_w(px(235.))
            .icon(IconName::Monitor)
            .dropdown_caret(true)
            .label(self.target.name().to_owned())
            .accessibility_label(format!("Machine, {}", self.target.name()))
            .disabled(self.adding);
        title.child(
            SearchMenu::popup("project-machines", button, self.menu.as_ref(), cx).on_open_change(
                cx.listener(|view, open, window, cx| {
                    if *open {
                        view.pick_machine(window, cx);
                    } else {
                        view.menu = None;
                        cx.notify();
                    }
                }),
            ),
        )
    }

    fn pick_machine(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.adding || self.menu.is_some() {
            return;
        }
        let choices = self
            .machines
            .iter()
            .map(|m| Choice::machine(m.id(), m.name(), m.check().is_ok(), self.target.id()))
            .collect();
        let menu = cx.new(|cx| SearchMenu::new(Kind::Machines, choices, None, window, cx));
        cx.subscribe(&menu, |view, menu, picked: &Picked, cx| {
            if view.menu.as_ref() != Some(&menu) {
                return;
            }
            view.menu = None;
            if let Some(id) = &picked.0
                && !view.adding
                && id != view.target.id()
                && let Some(target) = view.machines.iter().find(|m| m.id() == id)
            {
                view.target = target.clone();
                view.load(cx);
            }
            cx.notify();
        })
        .detach();
        self.menu = Some(menu);
        cx.notify();
    }

    fn choose(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.adding || self.menu.is_some() || !self.check_target(cx) {
            return;
        }
        let generation = self.generation;
        if self.target.client().is_remote() {
            let folders = Folders::open(self.target.clone(), window, cx);
            cx.subscribe(&folders, move |view, _, path: &Folder, cx| {
                if generation == view.generation && !view.adding {
                    view.selection = Some(path.0.clone());
                    cx.notify();
                }
            })
            .detach();
            return;
        }

        let answer = desktop_ui::prompt_for_paths(
            cx,
            PathPromptOptions {
                files: false,
                directories: true,
                multiple: false,
                prompt: Some("Choose Folder".into()),
            },
        );
        cx.spawn(async move |view, cx| {
            let result = answer.await;
            let _ = view.update(cx, |view, cx| {
                if view.generation != generation || view.adding {
                    return;
                }
                match result {
                    Ok(Ok(Some(paths))) => {
                        if let Some(path) = paths.first().and_then(|path| path.to_str()) {
                            view.selection = Some(path.to_owned());
                        }
                    }
                    Ok(Err(error)) => view.error = Some(error.to_string()),
                    _ => {}
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn clone_repository(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.adding || self.menu.is_some() || !self.check_target(cx) {
            return;
        }
        let generation = self.generation;
        let sheet = CloneRepository::open(self.target.clone(), None, window, cx);
        cx.subscribe(&sheet, move |view, _, project: &Project, cx| {
            if generation == view.generation {
                view.finish(project.clone(), cx);
            }
        })
        .detach();
    }

    fn check_target(&mut self, cx: &mut Context<Self>) -> bool {
        if let Err(error) = self.target.check() {
            self.error = Some(error.to_string());
            self.selection = None;
            cx.notify();
            return false;
        }
        true
    }

    fn finish(&mut self, project: Project, cx: &mut Context<Self>) {
        if !self.check_target(cx) {
            return;
        }
        cx.emit(Registered {
            machine: self.target.id().to_owned(),
            project,
        });
        cx.emit(DismissEvent);
    }

    fn add(&mut self, path: String, cx: &mut Context<Self>) {
        if self.adding || path.trim().is_empty() {
            return;
        }
        self.adding = true;
        self.error = None;
        let target = self.target.clone();
        run(
            cx,
            async move {
                let project = target
                    .verified()
                    .await?
                    .post::<Project>(
                        "/v1/projects",
                        &json!({"folderPath":path,"origin":"codevisor"}),
                    )
                    .await?;
                target.check()?;
                project.registered(target.id(), Some(&path))
            },
            |view, result, cx| {
                view.adding = false;
                match result {
                    Ok(project) => view.finish(project, cx),
                    Err(error) => view.error = Some(error.to_string()),
                }
            },
        )
        .detach();
        cx.notify();
    }

    fn suggestions(&self, cx: &Context<Self>) -> Div {
        let container = column()
            .w_full()
            .h(px(216.))
            .items_center()
            .justify_center()
            .rounded(px(10.))
            .bg(cx.theme().muted.opacity(0.45));
        if self.loading.is_some() {
            return container.child(Spinner::new().small());
        }
        let Some(recent) = &self.recent else {
            return container
                .gap(px(8.))
                .child(muted("Couldn’t Load Recent Folders", cx))
                .child(
                    Button::new("retry")
                        .small()
                        .label("Try Again")
                        .disabled(self.adding)
                        .on_click(cx.listener(|view, _, _, cx| view.load(cx))),
                );
        };
        if recent.is_empty() {
            return container.child(muted("No Recent Folders", cx));
        }
        container.child(
            column()
                .id("recent-folders")
                .size_full()
                .overflow_y_scroll()
                .child(
                    row()
                        .w_full()
                        .flex_wrap()
                        .p(px(8.))
                        .gap(px(4.))
                        .justify_center()
                        .children(recent.iter().map(|folder| self.tile(folder, cx))),
                ),
        )
    }

    fn tile(&self, folder: &Recommendation, cx: &Context<Self>) -> impl IntoElement {
        let generation = self.generation;
        let path = folder.path.clone();
        let help = path.clone();
        let selected = self.selection.as_ref() == Some(&path);
        let hover = cx.theme().foreground.opacity(0.06);
        column()
            .id(path.clone())
            .w(px(100.))
            .h(px(100.))
            .py(px(4.))
            .gap(px(4.))
            .role(Role::Button)
            .aria_label(folder.name.clone())
            .aria_selected(selected)
            .tab_index(0)
            .items_center()
            .cursor_pointer()
            .rounded(px(6.))
            .hover(move |style| style.bg(hover))
            .tooltip(move |window, cx| Tooltip::new(help.clone()).build(window, cx))
            .child(
                div()
                    .p(px(4.))
                    .rounded(px(6.))
                    .when(selected, |d| d.bg(hover))
                    .child(icon(IconName::Folder, 48.).text_color(cx.theme().primary)),
            )
            .child(
                div()
                    .text_center()
                    .text_size(px(12.))
                    .px(px(4.))
                    .line_clamp(2)
                    .rounded(px(4.))
                    .when(selected, |d| {
                        d.bg(cx.theme().primary).text_color(gpui::white())
                    })
                    .child(folder.name.clone()),
            )
            .on_click(cx.listener(move |view, _, _, cx| {
                if !view.adding && generation == view.generation {
                    view.selection = Some(path.clone());
                    cx.notify();
                }
            }))
    }
}

impl Render for AddProject {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        column()
            .w_full()
            .flex_shrink_0()
            .gap(px(12.))
            .p(px(20.))
            .child(self.header(cx))
            .child(self.suggestions(cx))
            .when_some(self.selection.clone(), |d, path| {
                d.child(muted(path, cx).truncate())
            })
            .when_some(self.error.clone(), |d, message| {
                d.child(sheet::error(message, cx))
            })
            .child(
                row()
                    .gap(px(8.))
                    .flex_wrap()
                    .child(
                        Button::new("choose")
                            .label("Choose Folder…")
                            .disabled(self.adding)
                            .on_click(cx.listener(|view, _, window, cx| view.choose(window, cx))),
                    )
                    .child(
                        Button::new("clone")
                            .label("Clone Repository…")
                            .disabled(self.adding)
                            .on_click(
                                cx.listener(|view, _, window, cx| {
                                    view.clone_repository(window, cx)
                                }),
                            ),
                    )
                    .child(div().flex_1())
                    .child(
                        Button::new("cancel")
                            .label("Cancel")
                            .disabled(self.adding)
                            .on_click(cx.listener(|view, _, window, cx| view.cancel(window, cx))),
                    )
                    .child(
                        Button::new("add")
                            .primary()
                            .label("Add")
                            .loading(self.adding)
                            .disabled(
                                self.selection.is_none() || self.adding || self.menu.is_some(),
                            )
                            .on_click(cx.listener(|view, _, window, cx| view.submit(window, cx))),
                    ),
            )
    }
}
