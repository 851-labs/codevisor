use super::{Project, Transfer};
use crate::{
    editor::Route,
    sheet::{self, Sheet},
};
use anyhow::{Context as _, Result, ensure};
use desktop_projects::{
    RepositoryCheckout, RepositoryEvent, RepositoryHost, RepositorySetup, RepositorySheet,
};
use desktop_ui::{run, run_in};
use gpui::{
    Context, DismissEvent, Entity, EventEmitter, IntoElement, Render, Task, Window, div,
    prelude::*, px,
};
use gpui_component::{Sizable as _, button::Button};
use std::{future::Future, pin::Pin};

#[cfg(test)]
mod tests;

const CHANGED: &str = "The project changed. Reopen bot settings to refresh it.";

pub(crate) struct CloneRepository {
    target: Route,
    transfer: Option<Transfer>,
    state: State,
}

enum State {
    Loading { _task: Task<()> },
    Ready(Entity<RepositorySheet>),
    Access(Entity<RepositorySheet>),
    Error(String),
    Closed,
}

impl RepositoryHost for Route {
    fn server_id(&self) -> &str {
        self.id()
    }

    fn name(&self) -> &str {
        self.name()
    }

    fn client(&self) -> &desktop_core::Client {
        self.client()
    }

    fn available(&self) -> bool {
        self.check().is_ok()
    }

    fn verify_installation(&self) -> Pin<Box<dyn Future<Output = Result<String>> + Send + '_>> {
        Box::pin(async {
            self.verified().await?;
            Ok(self.installation()?.to_owned())
        })
    }
}

impl Project {
    pub(super) fn checkout(&self) -> Result<RepositoryCheckout> {
        let [location] = self.locations.as_slice() else {
            anyhow::bail!(CHANGED);
        };
        ensure!(
            self.eligible()
                && !location.id.is_empty()
                && self.id.eq_ignore_ascii_case(&location.project_id),
            "{CHANGED}"
        );
        Ok(RepositoryCheckout {
            id: self.id.clone(),
            machine: location.server_id.clone(),
            folder: location.folder_path.clone(),
            location: location.id.clone(),
            created_at: self.created_at.parse().context(CHANGED)?,
            repository: self.repository().map(str::to_owned),
            remote: self.remote().map(str::to_owned),
        })
    }

    fn cloned_project(mut projects: Vec<Project>, receipt: &RepositoryCheckout) -> Result<Project> {
        projects.retain(|p| p.id.eq_ignore_ascii_case(&receipt.id));
        let project = projects.pop().context(CHANGED)?;
        ensure!(
            projects.is_empty() && project.checkout()? == *receipt,
            "{CHANGED}"
        );
        Ok(project)
    }
}

impl Transfer {
    async fn prepare(&self, target: &Route) -> Result<(Route, RepositoryCheckout)> {
        self.source.check_transfer_to(target)?;
        let list = Project::list(&self.source).await?;
        let current = self.project.require_current(&list)?;
        ensure!(current.setup_label().is_some(), "{CHANGED}");
        self.source.check_transfer_to(target)?;
        Ok((self.source.clone(), current.checkout()?))
    }
}

impl EventEmitter<Project> for CloneRepository {}
impl EventEmitter<DismissEvent> for CloneRepository {}

pub(crate) struct AccessGranted;
impl EventEmitter<AccessGranted> for CloneRepository {}

impl CloneRepository {
    pub fn authorize(
        target: Route,
        access: desktop_projects::RepositoryAccess,
        window: &mut Window,
        cx: &mut gpui::App,
    ) -> Result<Entity<Self>> {
        let sheet = access.mount(window, cx)?;
        let view = cx.new(|cx| {
            cx.subscribe(
                &sheet,
                |view: &mut Self, sender, event: &RepositoryEvent, cx| {
                    if !matches!(&view.state, State::Access(active) if active == &sender) {
                        return;
                    }
                    let ready = matches!(event, RepositoryEvent::AccessGranted)
                        && sender.read(cx).connected(cx)
                        && view.target.check().is_ok();
                    view.close(cx);
                    if ready {
                        cx.emit(AccessGranted);
                    }
                },
            )
            .detach();
            Self {
                target,
                transfer: None,
                state: State::Access(sheet),
            }
        });
        sheet::present(&view, window, cx);
        Ok(view)
    }

    pub fn open(
        target: Route,
        transfer: Option<Transfer>,
        window: &mut Window,
        cx: &mut gpui::App,
    ) -> Entity<Self> {
        let view = cx.new(|cx| {
            let mut view = Self {
                target,
                transfer,
                state: State::Closed,
            };
            view.load(window, cx);
            view
        });
        sheet::present(&view, window, cx);
        view
    }

    fn load(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let target = self.target.clone();
        let transfer = self.transfer.clone();
        let task = run_in(
            window,
            cx,
            async move {
                let from = match transfer {
                    Some(transfer) => Some(transfer.prepare(&target).await?),
                    None => None,
                };
                RepositorySetup::prepare(target, from).await
            },
            |view, result, window, cx| {
                if matches!(view.state, State::Closed) {
                    return;
                }
                view.state = match result.and_then(|setup| setup.mount(window, cx)) {
                    Ok(sheet) => {
                        cx.subscribe(&sheet, Self::event).detach();
                        State::Ready(sheet)
                    }
                    Err(error) => State::Error(error.to_string()),
                };
            },
        );
        self.state = State::Loading { _task: task };
    }

    fn event(
        &mut self,
        sheet: Entity<RepositorySheet>,
        event: &RepositoryEvent,
        cx: &mut Context<Self>,
    ) {
        if !matches!(&self.state, State::Ready(active) if active == &sheet) {
            return;
        }
        let receipt = match event {
            RepositoryEvent::AccessGranted => return,
            RepositoryEvent::Cancel => return self.close(cx),
            RepositoryEvent::Added(None) => {
                self.state = State::Error(CHANGED.into());
                cx.notify();
                return;
            }
            RepositoryEvent::Added(Some(receipt)) => receipt.clone(),
        };
        let target = self.target.clone();
        let source = self
            .transfer
            .as_ref()
            .map(|transfer| transfer.source.clone());
        let task = run(
            cx,
            async move {
                let projects = Project::list(&target).await?;
                if let Some(source) = source {
                    source.check_transfer_to(&target)?;
                }
                Project::cloned_project(projects, &receipt)
            },
            Self::verified,
        );
        self.state = State::Loading { _task: task };
        cx.notify();
    }

    fn verified(&mut self, result: Result<Project>, cx: &mut Context<Self>) {
        if matches!(self.state, State::Closed) {
            return;
        }
        let current = self.transfer.as_ref().map_or_else(
            || self.target.check(),
            |transfer| transfer.source.check_transfer_to(&self.target),
        );
        match current.and(result) {
            Ok(project) => {
                cx.emit(project);
                self.close(cx);
            }
            Err(_) => {
                self.state = State::Error(
                    "The clone finished but its folder couldn’t be verified. Reopen bot settings to check it.".into()
                );
            }
        }
    }

    fn close(&mut self, cx: &mut Context<Self>) {
        self.state = State::Closed;
        cx.emit(DismissEvent);
    }
}

impl Sheet for CloneRepository {
    const WIDTH: f32 = 520.;

    fn submit(&mut self, _: &mut Window, _: &mut Context<Self>) {}

    fn cancel(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let State::Ready(sheet) | State::Access(sheet) = &self.state
            && sheet.read(cx).connected(cx)
        {
            sheet.update(cx, |view, cx| view.cancel(window, cx));
        } else {
            self.close(cx);
        }
    }
}

impl Render for CloneRepository {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let content = match &self.state {
            State::Ready(sheet) | State::Access(sheet) if sheet.read(cx).connected(cx) => {
                let maximum = if matches!(self.state, State::Access(_)) {
                    348.
                } else {
                    492.
                };
                let height =
                    (window.viewport_size().height - px(100.)).clamp(px(250.), px(maximum));
                return div()
                    .w_full()
                    .h(height)
                    .child(sheet.clone())
                    .into_any_element();
            }
            State::Ready(_) | State::Access(_) => sheet::error(CHANGED, cx),
            State::Error(message) => sheet::error(message.clone(), cx),
            State::Loading { .. } => div().child("Checking project and machine…"),
            State::Closed => return div().into_any_element(),
        };
        sheet::body()
            .child(content)
            .child(
                Button::new("cancel-clone")
                    .small()
                    .label("Close")
                    .on_click(cx.listener(|view, _, _, cx| view.close(cx))),
            )
            .into_any_element()
    }
}
