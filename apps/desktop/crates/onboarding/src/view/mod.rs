mod git;
mod preparation;
mod progress;
mod questions;
mod sheet;

use crate::{
    Account, FailureStage, Onboarding, OnboardingEvent as Event, SPINNER_DELAY, Screen, Setup,
};
use desktop_ui::{Spinner, column, icon, muted, row};
use gpui::{
    Animation, AnimationExt, AnyElement, App, Context, Div, ElementId, FontWeight, Role,
    SharedString, Window, div, prelude::*, px, relative,
};
use gpui_component::{
    ActiveTheme, Disableable, Icon, Sizable,
    button::{Button, ButtonVariants},
    label::Label,
};
use gpui_kit_assets::IconName;
use std::time::Duration;

const MARK: &str =
    include_str!("../../../../../../packages/swift/CodevisorUI/Symbols/codevisor-mark.svg");
const DRAG_HEIGHT: f32 = 40.;
const CARD_WIDTH: f32 = 440.;
const CARD_PADDING: f32 = 20.;
pub(super) const LOCAL_DATA_TITLE: &str = "Codevisor Couldn’t Open Its Data";
pub(super) const LOCAL_DATA_HELP: &str = "Check that the data folder is available, then try again.";

pub(super) struct View<'a, 'b> {
    pub pane: &'a Onboarding,
    pub cx: &'a Context<'b, Onboarding>,
}

impl View<'_, '_> {
    pub(super) fn render(&self, window: &Window) -> impl IntoElement + use<> {
        let anchored = matches!(&self.pane.screen, Screen::Setup(setup) if !setup.git_required() && setup.question().is_none());
        let content = match &self.pane.screen {
            Screen::Preparing(phase) => self.preparation(phase),
            Screen::Welcome(account) => self.welcome(*account, false),
            Screen::LocalWelcome(account) => self.welcome(*account, true),
            Screen::Connecting { slow } => self.connecting(*slow),
            Screen::Failure { stage, message } => self.failure(*stage, message),
            Screen::SetupUnavailable(connection) => self.failure_page(
                FailureStage::Server,
                "Codevisor Couldn’t Load Setup",
                "The server didn’t return setup details. Check your connection and try again.",
                Event::RefreshSetup(*connection),
            ),
            Screen::Setup(setup) if setup.git_required() => self.git_help(),
            Screen::Setup(setup) => match setup.question() {
                Some(question) => self.question(setup, question),
                None => self.progress(setup, window),
            },
        };
        frame(content, self.pane.revision, anchored, window, self.cx)
            .id("onboarding")
            .track_focus(&self.pane.focus)
            .tab_group()
            .on_key_down(self.cx.listener(Onboarding::key))
    }

    fn welcome(&self, account: Account, local: bool) -> Div {
        let account_label = match account {
            Account::Unavailable => None,
            Account::SignedIn => Some("Codevisor Account…"),
            Account::SignedOut => Some("Sign in to Codevisor Cloud…"),
        };
        let connection = if local {
            self.hint(
                IconName::Server,
                "Work on this computer",
                "Start the included server and reopen it when you launch Codevisor. It stores your local projects and chats on this computer.",
            )
        } else {
            self.hint(
                IconName::Server,
                "Connect to a running server",
                "Enter the server address and a connection token if required. You can also choose a saved connection.",
            )
        };
        let work = self.hint(
            IconName::Folder,
            "Pick up your work",
            "Choose a project and set up the harnesses you want to use on that server.",
        );
        stack()
            .child(self.tile())
            .child(heading("Welcome to Codevisor"))
            .child(self.card().gap(px(16.)).child(connection).child(work))
            .child(
                column()
                    .items_center()
                    .gap(px(10.))
                    .when(local, |d| {
                        d.child(
                            self.button("start-local", crate::LOCAL_SERVER, Event::StartLocal)
                                .large()
                                .primary(),
                        )
                    })
                    .child(
                        self.button(
                            "connect",
                            if local {
                                "Connect to Another Server…"
                            } else {
                                "Connect to Server…"
                            },
                            Event::Connect,
                        )
                        .large()
                        .when(!local, |button| button.primary()),
                    )
                    .when_some(account_label, |d, label| {
                        d.child(self.button("account", label, Event::Account).large())
                    })
                    .child(self.button("skip", "Skip Setup", Event::Dismiss).ghost()),
            )
    }

    fn hint(&self, symbol: IconName, title: &'static str, detail: &'static str) -> Div {
        row()
            .gap(px(14.))
            .child(icon(symbol, 22.).text_color(self.cx.theme().primary))
            .child(
                column()
                    .flex_1()
                    .min_w_0()
                    .gap(px(3.))
                    .child(div().font_weight(FontWeight::SEMIBOLD).child(title))
                    .child(muted(detail, self.cx)),
            )
    }

    fn connecting(&self, slow: bool) -> Div {
        let text = if slow {
            "Codevisor is taking a while to connect…"
        } else {
            "Connecting to Codevisor…"
        };
        let spinner = slow || self.pane.elapsed(self.cx) >= SPINNER_DELAY;
        stack()
            .gap(px(14.))
            .child(mark(46.))
            .child(row().h(px(18.)).justify_center().when(spinner, |d| {
                d.child(self.fade(
                    "connecting-spinner",
                    200,
                    div().child(Spinner::new().small()),
                ))
            }))
            .child(
                muted(text, self.cx)
                    .text_size(px(12.))
                    .text_center()
                    .id("connecting")
                    .role(Role::Status)
                    .aria_label(text),
            )
            .child(self.button("hide", "Hide Setup", Event::Dismiss).ghost())
    }

    fn failure(&self, stage: FailureStage, message: &str) -> Div {
        let (title, fallback) = match stage {
            FailureStage::LocalData => (LOCAL_DATA_TITLE, LOCAL_DATA_HELP),
            FailureStage::Server => (
                "Codevisor Couldn’t Connect",
                "Check that the server is running and the address is correct.",
            ),
            FailureStage::DataUpgrade => (
                "Codevisor Couldn’t Update Your Data",
                "The data update didn’t finish. Try again to resume setup.",
            ),
        };
        let message = if stage == FailureStage::LocalData || message.trim().is_empty() {
            fallback
        } else {
            message.trim()
        };
        self.failure_page(stage, title, message, Event::TryAgain(stage))
    }

    fn failure_page(
        &self,
        stage: FailureStage,
        title: &'static str,
        message: &str,
        retry: Event,
    ) -> Div {
        let secondary = if stage == FailureStage::LocalData {
            "Show Data Folder"
        } else {
            "Continue Anyway"
        };
        let buttons = actions()
            .child(self.button("retry", "Try Again", retry).large().primary())
            .child(
                self.button("secondary", secondary, stage.secondary())
                    .large()
                    .when(stage != FailureStage::LocalData, |button| {
                        button.tooltip("Continue without this server.")
                    }),
            )
            .when(stage == FailureStage::Server, |d| {
                d.child(
                    self.button("change-server", "Change Server…", Event::Connect)
                        .large(),
                )
            });
        let report = self
            .button("report", "Report Issue…", Event::ReportIssue(stage))
            .link()
            .tooltip("Opens a new GitHub issue. Review the details before posting.");
        failure_panel(title, message, buttons, report, self.cx)
    }

    fn fade(&self, id: impl Into<ElementId>, millis: u64, body: Div) -> AnyElement {
        if self.cx.reduce_motion() {
            return body.into_any_element();
        }
        body.with_animation(id, Animation::new(Duration::from_millis(millis)), |d, t| {
            d.opacity(t)
        })
        .into_any_element()
    }

    fn button(&self, id: &'static str, label: &'static str, action: Event) -> Button {
        let revision = self.pane.revision;
        let default_action = self.pane.screen.default_action();
        Button::new(id)
            .label(label)
            .on_click(self.cx.listener(move |pane, _, _, cx| {
                if pane.revision == revision && pane.screen.default_action() == default_action {
                    cx.emit(action.clone());
                }
            }))
    }

    fn card(&self) -> Div {
        column()
            .w_full()
            .px(px(CARD_PADDING))
            .py(px(16.))
            .bg(self.cx.theme().popover)
            .text_color(self.cx.theme().popover_foreground)
            .border_1()
            .border_color(self.cx.theme().border)
            .rounded(px(22.))
            .shadow_sm()
    }

    fn tile(&self) -> Div {
        row()
            .justify_center()
            .size(px(58.))
            .rounded(px(13.))
            .shadow_md()
            .bg(self.cx.theme().primary)
            .child(mark(40.).text_color(self.cx.theme().primary_foreground))
    }
}

pub(super) fn frame(content: Div, revision: u64, anchored: bool, window: &Window, cx: &App) -> Div {
    let body = column()
        .min_h(relative(1.))
        .flex_none()
        .items_center()
        .map(|body| {
            if anchored {
                body.pt(px(icon_inset(window)))
            } else {
                body.justify_center()
            }
        })
        .px(px(horizontal_inset(window)))
        .pb(px(DRAG_HEIGHT))
        .child(content);
    column()
        .size_full()
        .bg(cx.theme().background)
        .text_color(cx.theme().foreground)
        .text_size(px(13.))
        .line_height(px(18.))
        .child(
            div()
                .h(px(DRAG_HEIGHT))
                .flex_none()
                .map(desktop_ui::titlebar),
        )
        .child(
            column()
                .id(("onboarding-scroll", revision))
                .flex_1()
                .min_h_0()
                .overflow_y_scroll()
                .child(body),
        )
}

pub(super) fn failure_panel(
    title: &'static str,
    message: &str,
    buttons: Div,
    link: Button,
    cx: &App,
) -> Div {
    stack()
        .child(mark(46.))
        .child(heading(title))
        .child(
            div()
                .id("failure-message")
                .role(Role::Alert)
                .aria_label(message.to_owned())
                .w_full()
                .text_size(px(12.))
                .text_center()
                .text_color(cx.theme().muted_foreground)
                .child(Label::new(message.to_owned()).selectable(true)),
        )
        .child(
            column()
                .w_full()
                .items_center()
                .gap(px(14.))
                .mt(px(4.))
                .child(buttons)
                .child(link),
        )
}

fn horizontal_inset(window: &Window) -> f32 {
    if window.viewport_size().width >= px(504.) {
        32.
    } else {
        16.
    }
}

fn icon_inset(window: &Window) -> f32 {
    let height = f32::from(window.viewport_size().height);
    let top = (height * 0.24).round().min(height - 400.);
    (top - DRAG_HEIGHT).max(0.)
}

fn mark(size: f32) -> Icon {
    Icon::default().data(MARK.as_bytes()).size(px(size))
}

fn stack() -> Div {
    column()
        .w_full()
        .max_w(px(CARD_WIDTH))
        .items_center()
        .gap(px(22.))
}

fn heading(title: impl Into<SharedString>) -> impl IntoElement {
    title_text(title, 19., 24.)
}

fn title_text(title: impl Into<SharedString>, size: f32, height: f32) -> impl IntoElement {
    let title = title.into();
    div()
        .id("heading")
        .role(Role::Heading)
        .aria_level(1)
        .aria_label(title.clone())
        .max_w_full()
        .text_size(px(size))
        .line_height(px(height))
        .font_weight(FontWeight::SEMIBOLD)
        .text_center()
        .child(title)
}

pub(super) fn actions() -> Div {
    row().w_full().flex_wrap().justify_center().gap(px(10.))
}
