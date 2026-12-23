mod api;
mod job;
mod progress;
mod view;

use std::collections::VecDeque;

use desktop_core::Client;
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
    job::{Job, Outcome, Update},
    progress::Progress,
};
use crate::{
    picker::AddEvent,
    widgets::{field, focus},
};

pub(crate) struct CloneSheet {
    client: Client,
    machine: String,
    base_folder: Option<String>,
    _details: Task<()>,
    focus: FocusHandle,
    url: Entity<InputState>,
    name: Entity<InputState>,
    name_edited: bool,
    phase: Phase,
    error: Option<String>,
}

enum Phase {
    Editing,
    Checking { _task: Task<()> },
    Checked(Check),
    Confirm(AuthStatus),
    Running(Running),
    SignedIn(Option<String>),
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

impl CloneSheet {
    pub fn new(client: Client, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let url = field("https://github.com/you/project.git", window, cx);
        let name = field("Optional", window, cx);
        cx.subscribe_in(&url, window, Self::on_input).detach();
        cx.subscribe_in(&name, window, Self::on_input).detach();
        focus(&url, window, cx);
        let details = Self::details(client.clone(), cx);
        Self {
            machine: client.base_url().to_owned(),
            base_folder: None,
            _details: details,
            client,
            focus: cx.focus_handle(),
            url,
            name,
            name_edited: false,
            phase: Phase::Editing,
            error: None,
        }
    }

    fn details(client: Client, cx: &mut Context<Self>) -> Task<()> {
        #[derive(Deserialize)]
        struct Machine {
            name: String,
        }
        run(
            cx,
            async move {
                Ok(tokio::join!(
                    client.get::<Machine>("/v1/info"),
                    client.get::<CloneSettings>("/v1/projects/clone-settings")
                ))
            },
            |this, result, _| {
                if let Ok((machine, settings)) = result {
                    if let Ok(machine) = machine {
                        this.machine = machine.name;
                    }
                    this.base_folder = settings.ok().map(|value| value.base_folder);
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
        if matches!(self.phase, Phase::Running(_) | Phase::Confirm(_)) {
            return;
        }
        match event {
            InputEvent::Change => {
                self.error = None;
                if input == &self.name {
                    self.name_edited = true;
                } else {
                    self.phase = Phase::Editing;
                    if !self.name_edited {
                        let name = api::derived_name(&input.read(cx).value()).to_owned();
                        self.name
                            .update(cx, |state, cx| state.set_value(name, window, cx));
                    }
                }
                cx.notify();
            }
            InputEvent::PressEnter { .. } => self.clone_repository(window, cx),
            _ => {}
        }
    }

    fn can_start(&self, cx: &App) -> bool {
        matches!(
            self.phase,
            Phase::Editing | Phase::Checked(_) | Phase::SignedIn(_)
        ) && !self.url.read(cx).value().trim().is_empty()
    }

    fn check(&mut self, cx: &mut Context<Self>) {
        if !self.can_start(cx) {
            return;
        }
        let client = self.client.clone();
        let url = self.url.read(cx).value().trim().to_owned();
        self.error = None;
        let task = run(
            cx,
            async move { api::check(&client, &url).await },
            |this, result, _| match result {
                Ok(check) => this.phase = Phase::Checked(check),
                Err(err) => {
                    this.phase = Phase::Editing;
                    this.error = Some(err.to_string());
                }
            },
        );
        self.phase = Phase::Checking { _task: task };
        cx.notify();
    }

    fn confirm_sign_in(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Phase::Checked(check) = &mut self.phase else {
            return;
        };
        let Some(status) = check.status.take().filter(|s| s.supported) else {
            return;
        };
        self.phase = Phase::Confirm(status);
        window.focus(&self.focus, cx);
        cx.notify();
    }

    fn sign_in(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Phase::Confirm(status) = &self.phase else {
            return;
        };
        let job = Job::SignIn(status.host.clone());
        self.start(job, Activity::Starting { installing: false }, window, cx);
    }

    fn clone_repository(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if !self.can_start(cx) {
            return;
        }
        let request = CloneRequest::new(
            Uuid::new_v4().to_string(),
            &self.url.read(cx).value(),
            &self.name.read(cx).value(),
        );
        let activity = Activity::Cloning {
            progress: None,
            lines: VecDeque::new(),
            scroll: ScrollHandle::new(),
        };
        self.start(Job::Clone(request), activity, window, cx);
    }

    fn start(&mut self, job: Job, activity: Activity, window: &mut Window, cx: &mut Context<Self>) {
        self.error = None;
        let (cancel, mut updates) = job.start(self.client.clone());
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
        window.focus(&self.focus, cx);
        cx.notify();
    }

    fn update(&mut self, update: Update, cx: &mut Context<Self>) {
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
                self.phase = Phase::Editing;
                match outcome {
                    Ok(Outcome::Cloned(project)) => cx.emit(AddEvent::Added(project)),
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
            Phase::Confirm(_) | Phase::Checking { .. } => {
                self.phase = Phase::Editing;
                focus(&self.url, window, cx);
            }
            _ => cx.emit(AddEvent::Cancel),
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
            Phase::Running(_) | Phase::Confirm(_) => self.focus.clone(),
            _ => self.url.focus_handle(cx),
        }
    }
}
