use super::{Project, Transfer};
use crate::editor::Route;
use crate::sheet::{self, Sheet};
use anyhow::{Result, ensure};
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

pub(crate) struct CloneRepository {
    target: Route,
    transfer: Option<Transfer>,
    url: Entity<InputState>,
    name: Entity<InputState>,
    derived: Option<String>,
    state: State,
    request: Option<Task<()>>,
    error: Option<String>,
}

enum State {
    Idle,
    Checking,
    Starting {
        id: Uuid,
        cancel: bool,
    },
    Running {
        id: Uuid,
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

impl Reply {
    fn validated(self, id: Uuid, machine: &str, source: Option<&Project>) -> Result<Self> {
        match self {
            Self::Pending { id: job, progress } => {
                ensure!(
                    job.eq_ignore_ascii_case(&id.to_string()),
                    "Unexpected clone job."
                );
                Ok(Self::Pending { id: job, progress })
            }
            Self::Done(project) => {
                let project = project.registered(machine, None)?;
                if let Some(source) = source {
                    source.validate_clone(&project)?;
                }
                Ok(Self::Done(project))
            }
        }
    }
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
        target: Route,
        transfer: Option<Transfer>,
        window: &mut Window,
        cx: &mut App,
    ) -> Entity<Self> {
        let view = cx.new(|cx: &mut Context<Self>| {
            let remote = transfer
                .as_ref()
                .and_then(|t| t.project.remote())
                .unwrap_or_default();
            let url = sheet::input(remote, "https://github.com/you/project.git", window, cx);
            let name = sheet::input(derived_name(remote), "Optional", window, cx);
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
                target,
                transfer,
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

    fn start(&mut self, id: Uuid, body: serde_json::Value, cx: &mut Context<Self>) {
        let target = self.target.clone();
        let source = self.transfer.as_ref().map(|t| t.source.clone());
        self.state = State::Starting { id, cancel: false };
        self.request = Some(run(
            cx,
            async move {
                if let Some(source) = source {
                    source.check()?;
                }
                target.check()?;
                target
                    .client()
                    .post("/v1/projects/from-git?background=1", &body)
                    .await
            },
            Self::receive,
        ));
    }

    fn receive(&mut self, result: Result<Reply>, cx: &mut Context<Self>) {
        let (id, cancel) = match &self.state {
            State::Starting { id, cancel } => (*id, *cancel),
            State::Running { id, .. } => (*id, false),
            _ => return,
        };
        let reply = result.and_then(|reply| {
            self.target.check()?;
            reply.validated(
                id,
                self.target.id(),
                self.transfer.as_ref().map(|t| &t.project),
            )
        });
        match reply {
            Ok(Reply::Done(project)) => {
                if !cancel {
                    cx.emit(project);
                }
                cx.emit(DismissEvent);
            }
            Ok(Reply::Pending { progress, .. }) => {
                if cancel {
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

    fn poll(&mut self, id: Uuid, progress: Option<Progress>, cx: &mut Context<Self>) {
        let target = self.target.clone();
        let path = job_path(id);
        self.state = State::Running { id, progress };
        self.request = Some(run(
            cx,
            async move {
                tokio::time::sleep(Duration::from_secs(1)).await;
                target.check()?;
                target.client().get(&path).await
            },
            Self::receive,
        ));
    }

    fn stop(&mut self, id: Uuid, cx: &mut Context<Self>) {
        self.state = State::Cancelling;
        let target = self.target.clone();
        let path = job_path(id);
        self.request = Some(run(
            cx,
            async move { target.verified().await?.delete::<()>(&path).await },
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
        self.transfer
            .is_none()
            .then(|| self.url.read(cx).focus_handle(cx))
    }

    fn submit(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        if !matches!(self.state, State::Idle) {
            return;
        }
        let input = self.url.read(cx).value();
        let entered_name = self.name.read(cx).value();
        let (url, name) = match &self.transfer {
            Some(transfer) => {
                let Some(remote) = transfer.project.remote() else {
                    return;
                };
                (remote, derived_name(remote))
            }
            None => (input.trim(), entered_name.trim()),
        };
        if url.is_empty() {
            return;
        }
        let id = Uuid::new_v4();
        let mut body = json!({"id":id, "url":url});
        if !name.is_empty() {
            body["name"] = json!(name);
        }
        self.error = None;
        self.state = State::Checking;
        let target = self.target.clone();
        let transfer = self.transfer.clone();
        self.request = Some(run(
            cx,
            async move {
                if let Some(transfer) = transfer {
                    transfer.verify(&target).await?;
                }
                target.verified().await?;
                Ok(())
            },
            move |view, result, cx| match result {
                Ok(()) => view.start(id, body, cx),
                Err(error) => {
                    view.state = State::Idle;
                    view.error = Some(error.to_string());
                }
            },
        ));
        cx.notify();
    }

    fn cancel(&mut self, _: &mut Window, cx: &mut Context<Self>) {
        match &mut self.state {
            State::Idle => cx.emit(DismissEvent),
            State::Checking => {
                self.request = None;
                cx.emit(DismissEvent);
            }
            State::Starting { cancel, .. } => *cancel = true,
            State::Running { id, .. } => {
                let id = *id;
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
            State::Cancelling | State::Starting { cancel: true, .. }
        );
        let setup = self.transfer.is_some();
        let field = |label, state| {
            sheet::field(label).child(
                Input::new(state)
                    .aria_label(label)
                    .appearance(false)
                    .small()
                    .w(px(260.))
                    .disabled(busy || setup),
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
                    .child(sheet::title(if setup { "Set Up Project" } else { "Clone Repository" }))
                    .child(muted(format!("On {}", self.target.name()), cx)),
            )
            .when_some(self.transfer.as_ref(), |d, transfer| {
                d.child(muted(format!(
                    "Set up {} from {} using its Git remote. Local changes and environment files stay on {}. You can review the project before adding it to the bot.",
                    transfer.project.name, transfer.source.name(), transfer.source.name()
                ), cx))
            })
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
                            .label(if setup { "Set Up" } else { "Clone" })
                            .loading(busy)
                            .disabled(!can_clone)
                            .on_click(cx.listener(|view, _, window, cx| view.submit(window, cx))),
                    ),
            )
    }
}

fn job_path(id: Uuid) -> String {
    format!("/v1/projects/from-git/{id}")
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
    fn clone_status_rejects_foreign_jobs_and_accepts_the_destinations_own_project_id() {
        let id = Uuid::from_u128(12);
        let pending = |id: Uuid| Reply::Pending {
            id: id.to_string(),
            progress: None,
        };
        assert!(pending(id).validated(id, "home", None).is_ok());
        assert!(
            pending(Uuid::from_u128(13))
                .validated(id, "home", None)
                .is_err()
        );

        let source = super::super::tests::project("peer", "remote", "repo");
        let reply =
            |machine, repo| Reply::Done(super::super::tests::project(machine, "adopted", repo));
        let done = reply("home", "repo")
            .validated(id, "home", Some(&source))
            .unwrap();
        assert!(matches!(done, Reply::Done(p) if p.id == "adopted"));
        assert!(
            reply("peer", "repo")
                .validated(id, "home", Some(&source))
                .is_err()
        );
        assert!(
            reply("home", "different")
                .validated(id, "home", Some(&source))
                .is_err()
        );
    }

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
