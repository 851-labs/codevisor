use super::{
    Project,
    clone::CloneRepository,
    folders::{Folder, Folders},
};
use crate::sheet::{self, Sheet};
use desktop_core::Client;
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
use url::{Host, Url};

pub(crate) struct AddProject {
    client: Client,
    machine: String,
    registered: HashSet<String>,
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

impl EventEmitter<Project> for AddProject {}
impl EventEmitter<DismissEvent> for AddProject {}

impl Sheet for AddProject {
    const WIDTH: f32 = 480.;

    fn submit(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        if let Some(path) = self.selection.clone() {
            self.add(path, cx);
        }
    }

    fn cancel(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        if !self.adding {
            cx.emit(DismissEvent);
        }
    }
}

impl AddProject {
    pub fn open(
        client: Client,
        machine: String,
        registered: HashSet<String>,
        window: &mut Window,
        cx: &mut App,
    ) -> Entity<Self> {
        let view = cx.new(|cx| {
            let mut view = Self {
                client,
                machine,
                registered,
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
        let client = self.client.clone();
        self.error = None;
        self.loading = Some(run(
            cx,
            async move {
                client
                    .get::<Vec<Recommendation>>("/v1/projects/recommendations?limit=12")
                    .await
            },
            |view, result, _| {
                view.loading = None;
                match result {
                    Ok(mut projects) => {
                        projects.retain(|p| !view.registered.contains(&p.path));
                        view.recent = Some(projects);
                    }
                    Err(error) => view.error = Some(error.to_string()),
                }
            },
        ));
        cx.notify();
    }

    fn choose(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !local_server(self.client.base_url()) {
            let folders = Folders::open(self.client.clone(), self.machine.clone(), window, cx);
            cx.subscribe(&folders, |view, _, path: &Folder, cx| {
                view.add(path.0.clone(), cx)
            })
            .detach();
            return;
        }

        let answer = cx.prompt_for_paths(PathPromptOptions {
            files: false,
            directories: true,
            multiple: false,
            prompt: Some("Add Project".into()),
        });
        cx.spawn(async move |view, cx| {
            let result = answer.await;
            let _ = view.update(cx, |view, cx| {
                match result {
                    Ok(Ok(Some(paths))) => {
                        if let Some(path) = paths.first().and_then(|path| path.to_str()) {
                            view.add(path.to_owned(), cx);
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

    fn clone_repository(&self, window: &mut Window, cx: &mut Context<Self>) {
        let sheet = CloneRepository::open(self.client.clone(), self.machine.clone(), window, cx);
        cx.subscribe(&sheet, |_, _, project: &Project, cx| {
            cx.emit(project.clone());
            cx.emit(DismissEvent);
        })
        .detach();
    }

    fn add(&mut self, path: String, cx: &mut Context<Self>) {
        if self.adding {
            return;
        }
        self.adding = true;
        self.error = None;
        let client = self.client.clone();
        run(
            cx,
            async move {
                client
                    .post::<Project>(
                        "/v1/projects",
                        &json!({"folderPath":path,"origin":"codevisor"}),
                    )
                    .await
            },
            |view, result, cx| {
                view.adding = false;
                match result {
                    Ok(project) => {
                        cx.emit(project);
                        cx.emit(DismissEvent);
                    }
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
            .on_click(cx.listener(move |view, event: &gpui::ClickEvent, _, cx| {
                view.selection = Some(path.clone());
                if event.click_count() >= 2 {
                    view.add(path.clone(), cx);
                }
                cx.notify();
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
            .child(sheet::title("Add Project").text_left())
            .child(self.suggestions(cx))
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
                            .disabled(self.selection.is_none() || self.adding)
                            .on_click(cx.listener(|view, _, window, cx| view.submit(window, cx))),
                    ),
            )
    }
}

fn local_server(base: &str) -> bool {
    Url::parse(base).ok().is_some_and(|url| match url.host() {
        Some(Host::Domain("localhost")) => true,
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        _ => false,
    })
}
