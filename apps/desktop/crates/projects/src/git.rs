mod api;
mod check;
mod checkout;
mod job;
mod progress;
mod publish;
mod repository;
mod sandbox;
mod source;
mod view;

use std::collections::VecDeque;

use desktop_ui::run;
use gpui::{
    App, Context, Entity, EventEmitter, FocusHandle, Focusable, KeyDownEvent, ScrollHandle, Task,
    Window,
};
use gpui_component::input::{InputEvent, InputState};
use serde::Deserialize;
use tokio::sync::oneshot;
use uuid::Uuid;

use self::{
    api::{AuthStatus, Check, CloneRequest, CloneSettings},
    checkout::Destination,
    job::{Job, Outcome, Update},
    progress::Progress,
};
use crate::{
    picker::AddEvent,
    routes::Route,
    widgets::{field, focus},
};

pub(crate) use checkout::Checkout;
pub use repository::{
    RepositoryAccess, RepositoryCheckout, RepositoryEvent, RepositorySetup, RepositorySheet,
};
pub use sandbox::{SandboxGit, SandboxSignIn, SandboxSignInEvent};

pub(crate) struct CloneSheet {
    target: Destination,
    publish: Option<Box<publish::Publish>>,
    purpose: Purpose,
    presentation: Presentation,
    machine: String,
    base_folder: Option<String>,
    _details: Option<Task<()>>,
    focus: FocusHandle,
    url: Entity<InputState>,
    name: Entity<InputState>,
    name_edited: bool,
    phase: Phase,
    error: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Presentation {
    Standard,
    AddProject,
    #[cfg(feature = "ui-frames")]
    Frame,
}

impl Presentation {
    fn read_only(self) -> bool {
        match self {
            #[cfg(feature = "ui-frames")]
            Self::Frame => true,
            _ => false,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Purpose {
    Clone,
    Access,
    Send,
    Review,
}

impl Purpose {
    fn embedded(self) -> bool {
        matches!(self, Self::Send | Self::Review)
    }
}

enum Phase {
    Editing,
    Checking { _task: Task<()> },
    Checked(Check),
    Reviewed(Check, std::sync::Arc<publish::Review>),
    Pushing { _task: Task<()> },
    Confirm(AuthStatus),
    Running(Running),
    SignedIn(Option<String>),
}

impl Phase {
    fn cancel_returns_to_form(&self, purpose: Purpose) -> bool {
        purpose == Purpose::Clone
            && matches!(
                self,
                Self::Confirm(_) | Self::Checking { .. } | Self::Reviewed(..)
            )
    }

    fn allows_clone(&self, target: &Destination) -> bool {
        if target.checked().is_err() {
            return false;
        }
        match self {
            Self::Editing | Self::SignedIn(_) => target.plan.is_none(),
            Self::Checked(check) => target.plan.is_none() || check.access.ok,
            _ => false,
        }
    }
}

struct Running {
    activity: Activity,
    cancel: Option<oneshot::Sender<()>>,
    _follow: Task<()>,
}

enum Activity {
    Cloning {
        progress: Option<Progress>,
        lines: VecDeque<String>,
        scroll: ScrollHandle,
    },
    Starting {
        installing: bool,
    },
    Waiting {
        code: String,
        link: String,
    },
}

impl EventEmitter<AddEvent> for CloneSheet {}
impl EventEmitter<repository::AccessGranted> for CloneSheet {}

impl CloneSheet {
    pub fn new(target: Destination, window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self::build(target, Purpose::Clone, window, cx)
    }

    pub(crate) fn for_add_project(
        target: Destination,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::build_with_details(
            target,
            Purpose::Clone,
            Presentation::AddProject,
            true,
            window,
            cx,
        )
    }

    #[cfg(feature = "ui-frames")]
    pub(crate) fn frame(target: Destination, window: &mut Window, cx: &mut Context<Self>) -> Self {
        Self::build_with_details(
            target,
            Purpose::Clone,
            Presentation::Frame,
            false,
            window,
            cx,
        )
    }

    #[cfg(feature = "ui-frames")]
    pub(crate) fn empty_frame(&self, cx: &gpui::App) -> bool {
        self.purpose == Purpose::Clone
            && self.presentation == Presentation::Frame
            && self.target.plan.is_none()
            && self.publish.is_none()
            && matches!(self.phase, Phase::Editing)
            && self.url.read(cx).value().is_empty()
            && self.name.read(cx).value().is_empty()
            && !self.name_edited
            && self.error.is_none()
            && self._details.is_none()
            && self.base_folder.is_none()
    }

    pub(crate) fn for_send(
        target: Destination,
        known_remote: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let purpose = if known_remote {
            Purpose::Send
        } else {
            Purpose::Review
        };
        let mut sheet = Self::build(target, purpose, window, cx);
        if known_remote && sheet.target.plan.is_some() {
            sheet.check(cx);
        }
        sheet
    }

    fn build(
        target: Destination,
        purpose: Purpose,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        Self::build_with_details(
            target,
            purpose,
            Presentation::Standard,
            purpose != Purpose::Access,
            window,
            cx,
        )
    }

    fn build_with_details(
        target: Destination,
        purpose: Purpose,
        presentation: Presentation,
        load_details: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Self {
        let url = field("https://github.com/you/project.git", window, cx);
        let name = field("Optional", window, cx);
        let sheet_focus = cx.focus_handle();
        if target.plan.is_none() {
            if !presentation.read_only() {
                cx.subscribe_in(&url, window, Self::on_input).detach();
                cx.subscribe_in(&name, window, Self::on_input).detach();
            }
            if !purpose.embedded() {
                focus(&url, window, cx);
            }
        } else if !purpose.embedded() {
            window.focus(&sheet_focus, cx);
        }
        let route = &target.route;
        let details = load_details.then(|| Self::details(route.clone(), cx));
        Self {
            publish: None,
            purpose,
            presentation,
            machine: route
                .name
                .clone()
                .unwrap_or_else(|| route.client.base_url().to_owned()),
            base_folder: None,
            _details: details,
            target,
            focus: sheet_focus,
            url,
            name,
            name_edited: false,
            phase: Phase::Editing,
            error: None,
        }
    }

    pub(crate) fn connected(&self) -> bool {
        self.target.checked().is_ok() && self.publish.as_ref().is_none_or(|plan| plan.live())
    }

    fn details(route: Route, cx: &mut Context<Self>) -> Task<()> {
        #[derive(Deserialize)]
        struct Machine {
            name: String,
        }
        run(
            cx,
            async move {
                let client = route.verified().await?;
                let name = if route.name.is_none() {
                    client.get::<Machine>("/v1/info").await.ok().map(|m| m.name)
                } else {
                    None
                };
                let settings = route
                    .checked()?
                    .get::<CloneSettings>("/v1/projects/clone-settings")
                    .await
                    .ok();
                Ok((name, settings))
            },
            |this, result, _| {
                if let Ok((machine, settings)) = result {
                    if let Some(name) = machine {
                        this.machine = name;
                    }
                    this.base_folder = settings.map(|value| value.base_folder);
                }
            },
        )
    }

    fn on_input(
        &mut self,
        input: &Entity<InputState>,
        event: &InputEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.target.plan.is_some()
            || matches!(
                self.phase,
                Phase::Running(_) | Phase::Confirm(_) | Phase::Reviewed(..) | Phase::Pushing { .. }
            )
        {
            return;
        }
        match event {
            InputEvent::Change => {
                self.error = None;
                if input == &self.name {
                    self.name_edited = true;
                } else {
                    self.phase = Phase::Editing;
                    if !self.name_edited && self.publish.is_none() {
                        let name = api::derived_name(&input.read(cx).value()).to_owned();
                        self.name
                            .update(cx, |state, cx| state.set_value(name, window, cx));
                    }
                }
                cx.notify();
            }
            InputEvent::PressEnter { .. } if self.publish.is_some() => self.review_push(window, cx),
            InputEvent::PressEnter { .. } => self.start_clone(Some(window), cx),
            _ => {}
        }
    }

    fn has_url(&self, cx: &App) -> bool {
        self.target.plan.is_some() || !self.url.read(cx).value().trim().is_empty()
    }

    fn start_clone(&mut self, window: Option<&mut Window>, cx: &mut Context<Self>) {
        if !self.can_start(cx) {
            return;
        }
        if let Some(window) = window {
            window.focus(&self.focus, cx);
        }
        let id = Uuid::new_v4().to_string();
        let request = match &self.target.plan {
            Some(plan) => CloneRequest::from_plan(id, plan),
            None => CloneRequest::new(id, &self.url.read(cx).value(), &self.name.read(cx).value()),
        };
        let activity = Activity::Cloning {
            progress: None,
            lines: VecDeque::new(),
            scroll: ScrollHandle::new(),
        };
        let source = match &mut self.phase {
            Phase::Checked(check) if check.access.ok => check.source.take(),
            _ => None,
        };
        self.start(Job::Clone(request, source), activity, cx);
    }

    fn start(&mut self, job: Job, activity: Activity, cx: &mut Context<Self>) {
        self.error = None;
        let (cancel, mut updates) = job.start(self.target.clone());
        let follow = cx.spawn(async move |weak, cx| {
            while let Some(update) = updates.recv().await {
                let finished = matches!(update, Update::Finished(_));
                let delivered = weak.update(cx, |this, cx| this.update(update, cx));
                if finished || delivered.is_err() {
                    return;
                }
            }
            let _ = weak.update(cx, |this, cx| {
                this.update(
                    Update::Finished(Err(anyhow::anyhow!("Git setup stopped unexpectedly."))),
                    cx,
                );
            });
        });
        self.phase = Phase::Running(Running {
            activity,
            cancel: Some(cancel),
            _follow: follow,
        });
        cx.notify();
    }

    fn update(&mut self, update: Update, cx: &mut Context<Self>) {
        if !self.connected() {
            return;
        }
        let Phase::Running(running) = &mut self.phase else {
            return;
        };
        match update {
            Update::Progress(value) => {
                if let Activity::Cloning { progress, .. } = &mut running.activity {
                    *progress = Some(value);
                }
            }
            Update::Log(line) => {
                if let Activity::Cloning { lines, scroll, .. } = &mut running.activity {
                    if lines.len() >= 100 {
                        lines.pop_front();
                    }
                    lines.push_back(line);
                    scroll.scroll_to_bottom();
                }
            }
            Update::Installing(installing) => running.activity = Activity::Starting { installing },
            Update::Verify { code, link } => running.activity = Activity::Waiting { code, link },
            Update::Finished(outcome) => {
                let cancelling = running.cancel.is_none();
                self.phase = Phase::Editing;
                match outcome {
                    _ if self.purpose != Purpose::Clone
                        && (cancelling || matches!(outcome, Ok(Outcome::Cancelled))) =>
                    {
                        cx.emit(AddEvent::Cancel)
                    }
                    Ok(_) if cancelling => {}
                    Ok(Outcome::Cloned(project)) => cx.emit(AddEvent::Added(*project)),
                    Ok(Outcome::SignedIn(_)) if self.purpose != Purpose::Clone => self.check(cx),
                    Ok(Outcome::SignedIn(account)) => self.phase = Phase::SignedIn(account),
                    Ok(Outcome::Cancelled) => {}
                    Err(err) => self.error = Some(err.to_string()),
                }
            }
        }
        cx.notify();
    }

    fn cancel(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        match &mut self.phase {
            Phase::Running(job) => {
                if let Some(stop) = job.cancel.take() {
                    let _ = stop.send(());
                }
            }
            Phase::Pushing { .. } => return,
            phase if phase.cancel_returns_to_form(self.purpose) => {
                self.phase = Phase::Editing;
                if self.target.plan.is_none() {
                    focus(&self.url, window, cx);
                } else {
                    window.focus(&self.focus, cx);
                }
            }
            _ => {
                self.phase = Phase::Editing;
                cx.emit(AddEvent::Cancel);
            }
        }
        cx.notify();
    }

    fn on_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if event.keystroke.key == "escape" {
            self.cancel(window, cx);
            cx.stop_propagation();
        }
    }
}

impl Focusable for CloneSheet {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        match self.phase {
            Phase::Running(_) | Phase::Confirm(_) | Phase::Reviewed(..) | Phase::Pushing { .. } => {
                self.focus.clone()
            }
            _ if self.target.plan.is_some() => self.focus.clone(),
            _ => self.url.focus_handle(cx),
        }
    }
}
