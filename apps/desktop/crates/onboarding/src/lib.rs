mod api;
#[cfg(target_os = "macos")]
mod installer;
mod progress;
mod recovery;
mod setup;
mod view;

pub use api::{Access, Answer, Choice, FirstRunStatus, LoginChoice, SeenQuestions};
pub use progress::Step;
pub use recovery::{Recovery, RecoveryEvent};
pub use setup::Setup;

use desktop_core::ConnectionId;
use gpui::{
    App, Context, EventEmitter, FocusHandle, Focusable, KeyDownEvent, Render, Task, Window,
    prelude::*,
};
use progress::Phase;
use setup::Completion;
use std::time::{Duration, Instant};

const SPINNER_DELAY: Duration = Duration::from_secs(2);

pub struct Onboarding {
    screen: Screen,
    #[cfg(target_os = "macos")]
    installer: installer::Installer,
    focus: FocusHandle,
    focus_pending: bool,
    revision: u64,
    started: Instant,
    wake: Option<Task<()>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Preparation {
    WaitingForProcess,
    Waiting(String),
    Starting {
        stage: &'static str,
        completed: u64,
        total: u64,
        work: Option<(u64, u64)>,
    },
    Migrating {
        step: String,
        name: String,
        completed: u64,
        total: u64,
    },
    MissingGit,
    Failed(String),
}

pub const LOCAL_SERVER: &str = if cfg!(target_os = "macos") {
    "Use This Mac"
} else {
    "Use This Computer"
};

pub enum Screen {
    Preparing(Preparation),
    Welcome(Account),
    LocalWelcome(Account),
    Connecting {
        slow: bool,
    },
    Failure {
        stage: FailureStage,
        message: String,
    },
    SetupUnavailable(ConnectionId),
    Setup(Box<Setup>),
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Account {
    Unavailable,
    SignedOut,
    SignedIn,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FailureStage {
    LocalData,
    Server,
    DataUpgrade,
}

#[derive(Clone, PartialEq, Eq)]
pub enum OnboardingEvent {
    RetryServer,
    Connect,
    StartLocal,
    Account,
    Harnesses(ConnectionId),
    Projects(ConnectionId),
    MachineSetup(ConnectionId),
    RefreshSetup(ConnectionId),
    Answer(Answer),
    SignInToClaude(ConnectionId),
    TryAgain(FailureStage),
    ContinueAnyway(FailureStage),
    ShowDataFolder,
    ReportIssue(FailureStage),
    GetStarted(ConnectionId),
    Dismiss,
}

impl EventEmitter<OnboardingEvent> for Onboarding {}

impl Onboarding {
    pub fn new(screen: impl Into<Screen>, cx: &mut Context<Self>) -> Self {
        let mut pane = Self {
            screen: screen.into(),
            #[cfg(target_os = "macos")]
            installer: Default::default(),
            focus: cx.focus_handle(),
            focus_pending: true,
            revision: 0,
            started: cx.background_executor().now(),
            wake: None,
        };
        pane.schedule(cx);
        pane
    }

    pub fn show(&mut self, screen: impl Into<Screen>, cx: &mut Context<Self>) {
        let new = screen.into();
        if let (Screen::Preparing(current), Screen::Preparing(next)) = (&self.screen, &new)
            && current.same_step(next)
        {
            self.screen = new;
            cx.notify();
            return;
        }
        self.screen = new;
        #[cfg(target_os = "macos")]
        {
            self.installer = Default::default();
        }
        self.started = cx.background_executor().now();
        self.reset_focus(cx);
    }

    pub fn update_status(
        &mut self,
        connection: ConnectionId,
        status: FirstRunStatus,
        cx: &mut Context<Self>,
    ) {
        if let Screen::Setup(setup) = &mut self.screen
            && setup.connection == connection
        {
            if setup.update(status) {
                self.reset_focus(cx);
            } else {
                self.refresh(cx);
            }
        }
    }

    pub fn update_models(
        &mut self,
        connection: ConnectionId,
        models: Step,
        cx: &mut Context<Self>,
    ) {
        if let Screen::Setup(setup) = &mut self.screen
            && setup.connection == connection
            && setup.models != models
        {
            setup.models = models;
            self.refresh(cx);
        }
    }

    pub fn finish_answer(
        &mut self,
        answer: &Answer,
        result: Result<FirstRunStatus, String>,
        cx: &mut Context<Self>,
    ) {
        let Screen::Setup(setup) = &mut self.screen else {
            return;
        };
        match setup.finish(answer, result) {
            Completion::Stale => (),
            Completion::Updated => self.reset_focus(cx),
            Completion::SignIn => {
                self.revision += 1;
                cx.emit(OnboardingEvent::SignInToClaude(setup.connection));
                self.refresh(cx);
            }
        }
    }

    pub fn finish_sign_in(
        &mut self,
        connection: ConnectionId,
        models: Step,
        cx: &mut Context<Self>,
    ) {
        if let Screen::Setup(setup) = &mut self.screen
            && setup.connection == connection
            && setup.finish_sign_in(models)
        {
            self.reset_focus(cx);
        }
    }

    fn reset_focus(&mut self, cx: &mut Context<Self>) {
        self.focus_pending = true;
        self.revision += 1;
        self.refresh(cx);
    }

    fn refresh(&mut self, cx: &mut Context<Self>) {
        self.schedule(cx);
        cx.notify();
    }

    fn elapsed(&self, cx: &App) -> Duration {
        cx.background_executor()
            .now()
            .saturating_duration_since(self.started)
    }

    fn schedule(&mut self, cx: &mut Context<Self>) {
        let now = self.elapsed(cx);
        let next = match &mut self.screen {
            Screen::Connecting { slow: false } if now < SPINNER_DELAY => Some(SPINNER_DELAY - now),
            Screen::Setup(setup) if setup.finished_questions() => {
                cx.emit(OnboardingEvent::Dismiss);
                None
            }
            Screen::Setup(setup) => setup.advance(now, cx.reduce_motion()),
            _ => None,
        };
        self.wake = next.map(|delay| {
            cx.spawn(async move |weak, cx| {
                cx.background_executor().timer(delay).await;
                let _ = weak.update(cx, |pane, cx| pane.refresh(cx));
            })
        });
    }

    fn answer(&mut self, choice: Choice, cx: &mut Context<Self>) {
        if let Screen::Setup(setup) = &mut self.screen
            && let Some(answer) = setup.answer(choice, self.revision)
        {
            self.reset_focus(cx);
            cx.emit(OnboardingEvent::Answer(answer));
        }
    }

    fn skip_failed_folder(&mut self, cx: &mut Context<Self>) {
        if let Screen::Setup(setup) = &mut self.screen
            && setup.skip_failed_folder()
        {
            self.reset_focus(cx);
        }
    }

    fn key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        let key = &event.keystroke;
        if key.modifiers.modified() || event.is_held {
            return;
        }
        let action = match key.key.as_str() {
            "escape" => self.screen.escape_action(self.revision),
            "enter" if self.focus.is_focused(window) => self.screen.default_action(),
            _ => return,
        };
        if let Some(action) = action {
            if matches!(action, OnboardingEvent::Answer(_)) {
                self.reset_focus(cx);
            }
            cx.emit(action);
        }
        window.prevent_default();
        cx.stop_propagation();
    }
}

impl Screen {
    pub fn first_run(seen: bool, account: Account) -> Option<Self> {
        (!seen).then_some(Self::Welcome(account))
    }

    fn default_action(&self) -> Option<OnboardingEvent> {
        match self {
            Self::Welcome(_) => Some(OnboardingEvent::Connect),
            Self::LocalWelcome(_) => Some(OnboardingEvent::StartLocal),
            Self::Preparing(
                Preparation::Failed(_)
                | Preparation::WaitingForProcess
                | Preparation::Waiting(_)
                | Preparation::Starting { .. },
            ) => Some(OnboardingEvent::RetryServer),
            Self::Failure { stage, .. } => Some(OnboardingEvent::TryAgain(*stage)),
            Self::SetupUnavailable(connection) => Some(OnboardingEvent::RefreshSetup(*connection)),
            Self::Setup(setup) if !setup.busy() && setup.question().is_none() => {
                match setup.phase() {
                    Phase::Ready | Phase::Slow => {
                        Some(OnboardingEvent::GetStarted(setup.connection))
                    }
                    Phase::Failed(_) => Some(OnboardingEvent::RefreshSetup(setup.connection)),
                    _ => None,
                }
            }
            _ => None,
        }
    }

    fn escape_action(&mut self, sequence: u64) -> Option<OnboardingEvent> {
        match self {
            Self::Failure { .. } => None,
            Self::Preparing(_) => Some(OnboardingEvent::Connect),
            Self::Setup(setup) if setup.busy() => None,
            Self::Setup(setup) => {
                let Some(question) = setup.question() else {
                    return Some(OnboardingEvent::Dismiss);
                };
                setup
                    .answer(question.decline(), sequence)
                    .map(OnboardingEvent::Answer)
            }
            _ => Some(OnboardingEvent::Dismiss),
        }
    }
}

impl From<Setup> for Screen {
    fn from(setup: Setup) -> Self {
        Self::Setup(Box::new(setup))
    }
}

impl FailureStage {
    fn secondary(self) -> OnboardingEvent {
        match self {
            Self::LocalData => OnboardingEvent::ShowDataFolder,
            Self::Server | Self::DataUpgrade => OnboardingEvent::ContinueAnyway(self),
        }
    }
}

impl Focusable for Onboarding {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl Render for Onboarding {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if std::mem::take(&mut self.focus_pending) {
            window.focus(&self.focus, cx);
        }
        view::View { pane: self, cx }.render(window)
    }
}

#[cfg(test)]
mod tests;

impl Preparation {
    fn same_step(&self, next: &Self) -> bool {
        match (self, next) {
            (Self::Migrating { step: a, .. }, Self::Migrating { step: b, .. }) => a == b,
            (Self::Starting { .. }, Self::Starting { .. }) => true,
            (Self::MissingGit, Self::MissingGit) => true,
            _ => false,
        }
    }
}
