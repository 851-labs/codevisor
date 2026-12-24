use desktop_ui::{column, icon, row};
use gpui::{
    App, Context, Div, EventEmitter, FocusHandle, Focusable, KeyDownEvent, Render, Task, Window,
    div, prelude::*, px,
};
use gpui_component::{
    Disableable as _, Sizable as _, button::ButtonVariants as _, clipboard::Clipboard,
};
use gpui_kit_assets::IconName;
use tokio::sync::{mpsc, oneshot};

use super::{JobTarget as _, Next, Review, SandboxGit, SandboxSignInEvent, Update};
use crate::widgets::{button, caption, card, error, heading, spinner};

pub struct SandboxSignIn {
    git: SandboxGit,
    focus: FocusHandle,
    phase: Phase,
}

enum Phase {
    Review(Review),
    Running(Running),
    Failed,
    Finished,
}

struct Running {
    activity: Activity,
    cancel: Option<oneshot::Sender<()>>,
    _task: Task<()>,
}

#[derive(PartialEq, Eq)]
enum Activity {
    Checking,
    Starting,
    Installing,
    Waiting { code: String, link: String },
}

impl EventEmitter<SandboxSignInEvent> for SandboxSignIn {}

impl Focusable for SandboxSignIn {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus.clone()
    }
}

impl SandboxSignIn {
    pub(super) fn new(git: SandboxGit, cx: &mut Context<Self>) -> Self {
        Self {
            phase: Phase::Review(git.review),
            git,
            focus: cx.focus_handle(),
        }
    }

    fn begin(&mut self, consent: Option<Review>, cx: &mut Context<Self>) {
        if self.git.plan.checked().is_err() {
            return self.finish(SandboxSignInEvent::Cancel, cx);
        }
        match self.phase {
            Phase::Review(review) if consent == Some(review) => {}
            Phase::Failed if consent.is_none() => {}
            _ => return,
        }
        let plan = self.git.plan.clone();
        let (stop, cancel) = oneshot::channel();
        let (updates, mut receiver) = mpsc::channel(4);
        let task = cx.spawn(async move |weak, cx| {
            let work =
                desktop_core::background(
                    async move { plan.authorize(consent, updates, cancel).await },
                );
            tokio::pin!(work);
            let result = loop {
                tokio::select! {
                    biased;
                    result = &mut work => break result,
                    Some(update) = receiver.recv() => {
                        if weak.update(cx, |this, cx| this.progress(update, cx)).is_err() {
                            return;
                        }
                    }
                }
            };
            let _ = weak.update(cx, |this, cx| this.complete(result, cx));
        });
        self.phase = Phase::Running(Running {
            activity: Activity::Checking,
            cancel: Some(stop),
            _task: task,
        });
        cx.notify();
    }

    fn progress(&mut self, update: Update, cx: &mut Context<Self>) {
        let Phase::Running(run) = &mut self.phase else {
            return;
        };
        let activity = match update {
            Update::Installing(true) => Activity::Installing,
            Update::Installing(false) => Activity::Starting,
            Update::Verify { code, link } => Activity::Waiting { code, link },
            Update::Finished(_) => Activity::Checking,
            _ => return,
        };
        if run.cancel.is_some() && run.activity != activity {
            run.activity = activity;
            cx.notify();
        }
    }

    fn complete(&mut self, result: anyhow::Result<Next>, cx: &mut Context<Self>) {
        let Phase::Running(run) = &self.phase else {
            return;
        };
        if run.cancel.is_none() || self.git.plan.checked().is_err() {
            return self.finish(SandboxSignInEvent::Cancel, cx);
        }
        self.phase = match result {
            Ok(Next::Finish(event)) => return self.finish(event, cx),
            Ok(Next::Review(review)) => Phase::Review(review),
            Err(_) => Phase::Failed,
        };
        cx.notify();
    }

    fn cancel(&mut self, cx: &mut Context<Self>) {
        if let Phase::Running(run) = &mut self.phase {
            if let Some(stop) = run.cancel.take() {
                let _ = stop.send(());
                cx.notify();
            }
            return;
        }
        self.finish(SandboxSignInEvent::Cancel, cx);
    }

    fn finish(&mut self, event: SandboxSignInEvent, cx: &mut Context<Self>) {
        if matches!(self.phase, Phase::Finished) {
            return;
        }
        self.phase = Phase::Finished;
        self.git.routes.revoke();
        cx.emit(event);
        cx.notify();
    }

    fn on_key(&mut self, event: &KeyDownEvent, _: &mut Window, cx: &mut Context<Self>) {
        if event.keystroke.key == "escape" {
            self.cancel(cx);
            cx.stop_propagation();
        }
    }

    fn open(&self, code: &str, cx: &mut Context<Self>) {
        if let Phase::Running(run) = &self.phase
            && run.cancel.is_some()
            && let Activity::Waiting {
                code: current,
                link,
            } = &run.activity
            && code == current
            && self.git.plan.checked().is_ok()
        {
            cx.open_url(link);
        }
    }

    fn message(&self) -> String {
        let host = self.git.plan.host.name.as_deref().unwrap_or("this machine");
        let service = self.git.plan.git.service;
        let reason = format!("Sandboxes use {host}’s {service} sign-in to clone and push.");
        match self.phase {
            Phase::Review(Review::Install) => {
                let cli = self.git.plan.git.cli.unwrap_or("the Git CLI");
                format!("{reason} Codevisor will install {cli} and configure Git on {host}.")
            }
            Phase::Review(Review::Manual) => {
                format!("{reason} Sign in on {host}, then check again.")
            }
            Phase::Review(Review::SignIn) => {
                format!("{reason} Sign in and configure Git on {host}?")
            }
            _ => reason,
        }
    }

    fn running(&self, run: &Running, cx: &App) -> Div {
        if run.cancel.is_none() {
            return spinner("Cancelling…", cx);
        }
        match &run.activity {
            Activity::Checking => spinner("Checking sign-in…", cx),
            Activity::Starting => spinner("Starting sign-in…", cx),
            Activity::Installing => spinner("Setting up Git access…", cx),
            Activity::Waiting { code, .. } => column()
                .gap_2()
                .child(
                    card(cx)
                        .p(px(10.))
                        .items_center()
                        .gap(px(4.))
                        .child(caption(
                            format!("Enter this code on {}.", self.git.plan.git.name),
                            cx,
                        ))
                        .child(heading(code.clone()).text_size(px(19.)))
                        .child(
                            Clipboard::new("sandbox-git-code")
                                .small()
                                .label("Copy Code")
                                .value(code.clone()),
                        ),
                )
                .child(spinner("Waiting for sign-in…", cx)),
        }
    }

    fn actions(&self, cx: &Context<Self>) -> Div {
        let cancelling = matches!(&self.phase, Phase::Running(run) if run.cancel.is_none());
        let actions = row()
            .flex_none()
            .gap(px(8.))
            .child(
                button("sandbox-git-cancel", "Cancel")
                    .disabled(cancelling)
                    .on_click(cx.listener(|this, _, _, cx| this.cancel(cx))),
            )
            .child(div().flex_1());
        let (label, consent) = match &self.phase {
            Phase::Review(review) => {
                let title = match review {
                    Review::Install => "Set Up & Sign In",
                    Review::SignIn => "Sign In",
                    Review::Manual => "Check Again",
                };
                (title, Some(*review))
            }
            Phase::Failed => ("Try Again", None),
            Phase::Running(run) if !cancelling => {
                let Activity::Waiting { code, .. } = &run.activity else {
                    return actions;
                };
                let code = code.clone();
                return actions.child(
                    button("sandbox-git-open", "Open Browser")
                        .icon(icon(IconName::ExternalLink, 14.))
                        .primary()
                        .on_click(cx.listener(move |this, _, _, cx| this.open(&code, cx))),
                );
            }
            _ => return actions,
        };
        actions.child(
            button("sandbox-git-confirm", label)
                .primary()
                .on_click(cx.listener(move |this, _, _, cx| this.begin(consent, cx))),
        )
    }
}

impl Render for SandboxSignIn {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let git = &self.git.plan.git;
        column()
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::on_key))
            .w_full()
            .min_w_0()
            .p(px(20.))
            .gap(px(14.))
            .child(
                column()
                    .gap(px(4.))
                    .child(heading(format!("Sign In to {}", git.service)).text_size(px(16.)))
                    .child(
                        caption(format!("{} · {}", git.name, self.git.profile_name), cx).truncate(),
                    ),
            )
            .child(caption(self.message(), cx))
            .map(|view| match &self.phase {
                Phase::Running(run) => view.child(self.running(run, cx)),
                Phase::Failed => view.child(error(
                    "Couldn’t confirm sign-in. Check the project and host, then try again.",
                    cx,
                )),
                _ => view,
            })
            .child(self.actions(cx))
    }
}
