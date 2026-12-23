use super::Project;
use crate::sheet::{self, Sheet};
use desktop_core::{Client, segment};
use desktop_ui::{column, muted, row, run};
use gpui::{
    App, Context, DismissEvent, Entity, EventEmitter, FocusHandle, Focusable, IntoElement, Render,
    Task, Window, div, prelude::*, px,
};
use gpui_component::{
    Disableable, Sizable,
    button::{Button, ButtonVariants},
    input::{Input, InputEvent, InputState},
};
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;
use uuid::Uuid;

pub(super) struct CloneRepository {
    client: Client,
    machine: String,
    url: Entity<InputState>,
    name: Entity<InputState>,
    derived: Option<String>,
    state: State,
    request: Option<Task<()>>,
    error: Option<String>,
}

enum State {
    Idle,
    Starting {
        cancel: bool,
    },
    Running {
        id: String,
        progress: Option<Progress>,
    },
    Cancelling,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Reply {
    Pending {
        #[serde(rename = "cloneId")]
        id: String,
        progress: Option<Progress>,
    },
    Done(Project),
}

#[derive(Deserialize)]
struct Progress {
    stage: String,
    percent: Option<f64>,
}

impl Progress {
    fn label(&self) -> String {
        let step = match self.stage.as_str() {
            "counting" => "Counting objects",
            "receiving" => "Receiving objects",
            "resolving" => "Resolving deltas",
            "checkout" => "Checking out files",
            "copying" => "Copying files",
            _ => "Connecting",
        };
        match self.percent {
            Some(percent) => format!("{step} · {percent:.0}%"),
            None => format!("{step}…"),
        }
    }
}

impl EventEmitter<Project> for CloneRepository {}
impl EventEmitter<DismissEvent> for CloneRepository {}

impl CloneRepository {
    pub fn open(
        client: Client,
        machine: String,
        window: &mut Window,
        cx: &mut App,
    ) -> Entity<Self> {
        let view = cx.new(|cx: &mut Context<Self>| {
            let url = sheet::input("", "https://github.com/you/project.git", window, cx);
            let name = sheet::input("", "Optional", window, cx);
            cx.subscribe_in(&url, window, |view, _, event, window, cx| {
                if matches!(event, InputEvent::Change) {
                    view.suggest_name(window, cx);
                }
            })
            .detach();
            cx.subscribe(&name, |view, _, event, cx| {
                if matches!(event, InputEvent::Change)
                    && view.derived.as_deref() != Some(view.name.read(cx).value().as_ref())
                {
                    view.derived = None;
                }
            })
            .detach();
            Self {
                client,
                machine,
                url,
                name,
                state: State::Idle,
                derived: Some(String::new()),
                request: None,
                error: None,
            }
        });
        sheet::present(&view, window, cx);
        view
    }

    fn suggest_name(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.derived.is_some() {
            let name = derived_name(&self.url.read(cx).value()).to_owned();
            self.derived = Some(name.clone());
            self.name
                .update(cx, |input, cx| input.set_value(name, window, cx));
        }
    }

    fn receive(&mut self, result: anyhow::Result<Reply>, cx: &mut Context<Self>) {
        match result {
            Ok(Reply::Done(project)) => {
                cx.emit(project);
                cx.emit(DismissEvent);
            }
            Ok(Reply::Pending { id, progress }) => {
                if matches!(self.state, State::Starting { cancel: true }) {
                    self.stop(id, cx);
                } else {
                    self.poll(id, progress, cx);
                }
            }
            Err(error) => {
                self.state = State::Idle;
                self.error = Some(error.to_string());
            }
        }
    }

    fn poll(&mut self, id: String, progress: Option<Progress>, cx: &mut Context<Self>) {
        let client = self.client.clone();
        let path = job_path(&id);
        self.state = State::Running { id, progress };
        self.request = Some(run(
            cx,
            async move {
                tokio::time::sleep(Duration::from_secs(1)).await;
                client.get(&path).await
            },
            Self::receive,
        ));
    }

    fn stop(&mut self, id: String, cx: &mut Context<Self>) {
        self.state = State::Cancelling;
        let client = self.client.clone();
        let path = job_path(&id);
        self.request = Some(run(
            cx,
            async move { client.delete::<()>(&path).await },
            move |view, result, cx| match result {
                Ok(()) => cx.emit(DismissEvent),
                Err(error) => {
                    view.error = Some(error.to_string());
                    view.poll(id, None, cx);
                }
            },
        ));
    }
}

impl Sheet for CloneRepository {
    fn focus(&self, cx: &App) -> Option<FocusHandle> {
        Some(self.url.read(cx).focus_handle(cx))
    }

    fn submit(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        let url = self.url.read(cx).value();
        if !matches!(self.state, State::Idle) || url.trim().is_empty() {
            return;
        }

        let name = self.name.read(cx).value();
        let mut body = json!({"id":Uuid::new_v4(), "url":url.trim()});
        if !name.trim().is_empty() {
            body["name"] = json!(name.trim());
        }
        self.error = None;
        self.state = State::Starting { cancel: false };
        let client = self.client.clone();
        self.request = Some(run(
            cx,
            async move {
                client
                    .post("/v1/projects/from-git?background=1", &body)
                    .await
            },
            Self::receive,
        ));
        cx.notify();
    }

    fn cancel(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        match &mut self.state {
            State::Idle => cx.emit(DismissEvent),
            State::Starting { cancel } => *cancel = true,
            State::Running { id, .. } => {
                let id = id.clone();
                self.stop(id, cx);
            }
            State::Cancelling => {}
        }
        cx.notify();
    }
}

impl Render for CloneRepository {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let busy = !matches!(self.state, State::Idle);
        let can_clone = !busy && !self.url.read(cx).value().trim().is_empty();
        let stopping = matches!(
            self.state,
            State::Cancelling | State::Starting { cancel: true }
        );
        let field = |label, state| {
            sheet::field(label).child(
                Input::new(state)
                    .aria_label(label)
                    .appearance(false)
                    .small()
                    .w(px(260.))
                    .disabled(busy),
            )
        };
        let fields = sheet::card(cx)
            .child(field("Repository URL", &self.url))
            .child(sheet::divider(cx))
            .child(field("Project Name", &self.name));
        sheet::body()
            .child(
                column()
                    .items_center()
                    .gap(px(4.))
                    .child(sheet::title("Clone Repository"))
                    .child(muted(format!("On {}", self.machine), cx)),
            )
            .child(fields)
            .when(busy, |d| {
                let progress = match &self.state {
                    State::Running {
                        progress: Some(p), ..
                    } => p.label(),
                    _ if stopping => "Cancelling…".to_owned(),
                    _ => "Connecting…".to_owned(),
                };
                d.child(muted(progress, cx))
            })
            .when_some(self.error.clone(), |d, error| {
                d.child(sheet::error(error, cx))
            })
            .child(
                row()
                    .child(
                        Button::new("cancel")
                            .label("Cancel")
                            .disabled(stopping)
                            .on_click(cx.listener(|view, _, window, cx| view.cancel(window, cx))),
                    )
                    .child(div().flex_1())
                    .child(
                        Button::new("clone")
                            .primary()
                            .label("Clone")
                            .loading(busy)
                            .disabled(!can_clone)
                            .on_click(cx.listener(|view, _, window, cx| view.submit(window, cx))),
                    ),
            )
    }
}

fn job_path(id: &str) -> String {
    format!("/v1/projects/from-git/{}", segment(id))
}

fn derived_name(url: &str) -> &str {
    let last = url
        .trim()
        .trim_end_matches('/')
        .rsplit(['/', ':'])
        .next()
        .unwrap_or_default();
    let name = last.strip_suffix(".git").unwrap_or(last);
    if name
        .as_bytes()
        .first()
        .is_some_and(u8::is_ascii_alphanumeric)
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        name
    } else {
        ""
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_a_safe_suggested_name_for_http_and_scp_style_remotes() {
        for (url, expected) in [
            (" https://host/a/Foo_b.3.git/ ", "Foo_b.3"),
            ("git@host:team/code-visor.git", "code-visor"),
            ("git@host:project", "project"),
            ("https://host/a/..", ""),
            ("git@host:-flag.git", ""),
            ("https://host/more?token=x", ""),
        ] {
            assert_eq!(derived_name(url), expected);
        }
    }
}
