mod access;
mod clone;
mod publish;
mod setup;

use desktop_ui::{column, icon, row};
use gpui::{Context, Div, Entity, FontWeight, Render, Window, div, prelude::*, px};
use gpui_component::{
    ActiveTheme as _, Disableable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    clipboard::Clipboard,
    input::{Input, InputState},
    progress::Progress,
    tooltip::Tooltip,
};
use gpui_kit_assets::IconName;

use super::{
    Activity, CloneSheet, Phase, Presentation, Purpose, Running,
    api::{AuthStatus, Check, guidance},
};
use crate::widgets::*;

impl CloneSheet {
    fn title(&self, title: &'static str, cx: &Context<Self>) -> Div {
        column()
            .gap(px(4.))
            .items_center()
            .child(heading(title).text_size(px(16.)))
            .child(caption(format!("On {}", self.machine), cx).truncate())
    }

    fn cancel_button(&self, cx: &Context<Self>) -> Button {
        let cancelling = matches!(&self.phase, Phase::Running(running) if running.cancel.is_none());
        button("clone-cancel", "Cancel")
            .disabled(cancelling)
            .on_click(cx.listener(|this, _, window, cx| this.cancel(window, cx)))
    }

    fn input(&self, title: &'static str, input: &Entity<InputState>) -> Div {
        row()
            .gap(px(6.))
            .child(div().w(px(110.)).child(title))
            .child(
                div().min_w_0().flex_1().child(
                    Input::new(input)
                        .small()
                        .aria_label(title)
                        .disabled(matches!(self.phase, Phase::Running(_))),
                ),
            )
    }

    fn read_only(title: &'static str, value: &str) -> Div {
        let value = value.to_owned();
        row()
            .gap(px(6.))
            .child(div().w(px(110.)).child(title))
            .child(
                div()
                    .id(title)
                    .min_w_0()
                    .flex_1()
                    .truncate()
                    .child(value.clone())
                    .tooltip(move |window, cx| Tooltip::new(value.clone()).build(window, cx)),
            )
    }

    fn fields(&self, cx: &Context<Self>) -> Div {
        card(cx)
            .p(px(12.))
            .gap(px(10.))
            .map(|view| match &self.target.plan {
                Some(plan) => view
                    .child(Self::read_only("Repository URL", &plan.url))
                    .child(Self::read_only("Project Name", &plan.name)),
                None => view
                    .child(self.input("Repository URL", &self.url))
                    .child(self.input("Project Name", &self.name)),
            })
            .map(|view| self.with_destination(view, cx))
    }

    fn with_destination(&self, view: Div, cx: &Context<Self>) -> Div {
        view.when_some(self.destination_hint(), |view, path| {
            view.child(
                row()
                    .gap_2()
                    .child(icon(IconName::Folder, 13.).text_color(cx.theme().muted_foreground))
                    .child(
                        caption(path.clone(), cx)
                            .id("clone-destination")
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .tooltip(move |window, cx| {
                                Tooltip::new(path.clone()).build(window, cx)
                            }),
                    ),
            )
        })
    }

    fn form(&self, cx: &Context<Self>) -> Div {
        let checking = matches!(self.phase, Phase::Checking { .. });
        let retry = self.error.is_some()
            || matches!(&self.phase, Phase::Checked(check) if !check.access.ok);
        let setup = self.target.plan.is_some();
        let copy = self.copy_approved();
        let options = column()
            .w_full()
            .gap(px(12.))
            .when_some(self.target.plan.as_ref(), |view, plan| {
                let source = plan.source.name.as_deref().unwrap_or("the source machine");
                view.child(caption(
                    format!(
                        "Clone {} on {} from its Git remote? Local changes stay on {source}.",
                        plan.name, self.machine
                    ),
                    cx,
                ))
            })
            .child(self.fields(cx))
            .map(|view| self.form_status(view, cx));
        sheet()
            .child(
                self.title(
                    if setup {
                        "Set Up Project"
                    } else {
                        "Clone Repository"
                    },
                    cx,
                )
                .flex_none(),
            )
            .child(
                div()
                    .id("clone-options")
                    .flex_1()
                    .min_h_0()
                    .w_full()
                    .overflow_y_scroll()
                    .child(options),
            )
            .child(
                row()
                    .mt(gpui::auto())
                    .flex_none()
                    .gap(px(8.))
                    .flex_wrap()
                    .child(self.cancel_button(cx))
                    .child(div().flex_1())
                    .child(
                        button(
                            "check-access",
                            if setup && retry {
                                "Try Again"
                            } else {
                                "Check Git Access"
                            },
                        )
                        .disabled(!self.can_check(cx))
                        .loading(checking)
                        .on_click(cx.listener(|this, _, _, cx| this.check(cx))),
                    )
                    .child(
                        button("clone", if copy { "Clone and Copy" } else { "Clone" })
                            .primary()
                            .disabled(!self.can_start(cx))
                            .on_click(cx.listener(|this, _, window, cx| {
                                this.start_clone(Some(window), cx)
                            })),
                    ),
            )
    }

    fn form_status(&self, view: Div, cx: &Context<Self>) -> Div {
        let setup = self.target.plan.is_some();
        view.map(|view| match &self.phase {
            Phase::Checked(check) => view
                .child(self.access(check, cx))
                .when(setup && check.access.ok, |view| {
                    view.child(self.setup_files(check, cx))
                }),
            Phase::SignedIn(account) => {
                let label = account
                    .as_ref()
                    .map_or("Signed in".into(), |name| format!("Signed in as {name}"));
                view.child(
                    row()
                        .gap_2()
                        .child(icon(IconName::CircleCheck, 16.).text_color(cx.theme().success))
                        .child(label),
                )
            }
            _ => view,
        })
        .when_some(self.error.as_ref(), |view, text| {
            view.child(error(text, cx))
        })
    }

    fn access(&self, check: &Check, cx: &Context<Self>) -> Div {
        let mut view = column().gap(px(6.));
        if check.access.ok {
            view = view.child(
                row()
                    .gap_2()
                    .child(icon(IconName::CircleCheck, 15.).text_color(cx.theme().success))
                    .child("Repository accessible"),
            );
        } else {
            view = view.child(error(guidance(check.access.code.as_deref()), cx));
        }
        let Some(status) = &check.status else {
            return view;
        };
        let state = if status.signed_in {
            status
                .account
                .as_ref()
                .map_or("Signed in".into(), |name| format!("Signed in as {name}"))
        } else if status.supported {
            "Not signed in".into()
        } else {
            "Use Git credentials on this machine".into()
        };
        view.child(
            row()
                .gap_2()
                .child(
                    caption(format!("{} · {state}", status.host), cx)
                        .flex_1()
                        .truncate(),
                )
                .when(
                    status.supported && (!status.signed_in || !check.access.ok),
                    |view| {
                        view.child(button("git-sign-in", "Sign In…").on_click(
                            cx.listener(|this, _, window, cx| this.confirm_sign_in(window, cx)),
                        ))
                    },
                ),
        )
    }

    fn sign_in_confirmation(&self, status: &AuthStatus, cx: &Context<Self>) -> Div {
        let description = if status.cli_installed {
            format!(
                "Sign in to {} and configure Git credentials for that host on {}.",
                status.host, self.machine
            )
        } else {
            let cli = status.cli.as_deref().unwrap_or("the Git provider CLI");
            format!(
                "Codevisor will install {cli} on {} and configure Git credentials for {} when you sign in.",
                self.machine, status.host
            )
        };
        sheet()
            .gap(px(20.))
            .child(
                column()
                    .items_center()
                    .gap_2()
                    .child(icon(IconName::KeyRound, 30.).text_color(cx.theme().muted_foreground))
                    .child(heading("Git Access").text_size(px(16.)))
                    .child(caption(description, cx).text_center()),
            )
            .child(
                row()
                    .mt(gpui::auto())
                    .flex_none()
                    .justify_between()
                    .child(self.cancel_button(cx))
                    .child(
                        button(
                            "sign-in",
                            if status.cli_installed {
                                "Sign In"
                            } else {
                                "Set Up & Sign In"
                            },
                        )
                        .primary()
                        .on_click(cx.listener(|this, _, window, cx| this.sign_in(window, cx))),
                    ),
            )
    }

    fn running(&self, job: &Running, cx: &Context<Self>) -> Div {
        let cancelling = job.cancel.is_none();
        let mut view = sheet();
        let mut footer = row()
            .mt(gpui::auto())
            .flex_none()
            .justify_between()
            .child(self.cancel_button(cx));
        match &job.activity {
            Activity::Cloning {
                progress,
                lines,
                scroll,
            } => {
                let label = progress
                    .as_ref()
                    .map(|value| value.label())
                    .unwrap_or_else(|| "Cloning…".into());
                let percent = progress.as_ref().and_then(|value| value.percent);
                let detail = progress.as_ref().and_then(|value| value.detail());
                if self.presentation == Presentation::Standard {
                    view = view
                        .child(self.title("Clone Repository", cx))
                        .child(self.fields(cx));
                } else {
                    view = self.clone_sheet(cx).child(self.clone_fields(cx));
                    footer = self.clone_footer(cx);
                }
                view = view
                    .child(
                        column()
                            .gap(px(6.))
                            .child(label)
                            .child(
                                Progress::new("clone-progress")
                                    .small()
                                    .loading(percent.is_none())
                                    .value(percent.unwrap_or(0.))
                                    .accessibility_label("Cloning repository"),
                            )
                            .when_some(detail, |view, text| view.child(caption(text, cx))),
                    )
                    .when(!lines.is_empty(), |view| {
                        view.child(
                            card(cx).p(px(8.)).child(
                                column()
                                    .id("clone-log")
                                    .h(px(94.))
                                    .gap(px(2.))
                                    .overflow_y_scroll()
                                    .track_scroll(scroll)
                                    .children(lines.iter().map(|line| {
                                        caption(line.clone(), cx).text_size(px(11.)).flex_none()
                                    })),
                            ),
                        )
                    });
            }
            Activity::Starting { installing } => {
                let activity = if *installing {
                    "Setting up Git access…"
                } else {
                    "Starting sign-in…"
                };
                view = view
                    .child(self.title("Git Access", cx))
                    .child(spinner(activity, cx));
            }
            Activity::Waiting { code, link } => {
                let target = link.clone();
                view = view
                    .child(self.title("Git Access", cx))
                    .child(
                        card(cx)
                            .items_center()
                            .p(px(14.))
                            .gap(px(8.))
                            .child(
                                div()
                                    .font_weight(FontWeight::SEMIBOLD)
                                    .text_size(px(20.))
                                    .child(code.clone()),
                            )
                            .child(
                                Clipboard::new("copy-code")
                                    .small()
                                    .label("Copy Code")
                                    .value(code.clone()),
                            ),
                    )
                    .child(spinner("Waiting for sign-in…", cx));
                footer = footer.child(
                    button("verify", "Open Browser")
                        .primary()
                        .disabled(cancelling)
                        .icon(icon(IconName::ExternalLink, 14.))
                        .tooltip(link.clone())
                        .on_click(move |_, _, cx| cx.open_url(&target)),
                );
            }
        }
        view.child(footer.when(cancelling, |view| view.child(spinner("Cancelling…", cx))))
    }
}

impl Render for CloneSheet {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let content = match &self.phase {
            Phase::Confirm(status) => self.sign_in_confirmation(status, cx),
            Phase::Running(job) => self.running(job, cx),
            _ if self.presentation != Presentation::Standard => self.clone_form(cx),
            _ if self.purpose == Purpose::Access => self.access_prompt(cx),
            Phase::Checking { .. } if self.purpose == Purpose::Send => sheet()
                .child(self.title("Set Up Project", cx))
                .child(spinner("Checking Git access…", cx))
                .child(self.cancel_button(cx)),
            _ => self
                .publish
                .as_ref()
                .map_or_else(|| self.form(cx), |plan| self.publish_form(plan, cx)),
        };
        let content = if self.presentation == Presentation::Standard {
            content
        } else {
            column().w_full().max_h_full().min_h_0().child(
                column()
                    .id("clone-options")
                    .min_h_0()
                    .w_full()
                    .overflow_y_scroll()
                    .child(content.h_auto().flex_none()),
            )
        };
        content
            .when(self.purpose.embedded(), |view| match self.phase {
                Phase::Checking { .. } if self.purpose == Purpose::Send => view.h_auto(),
                Phase::Running(_) => view.h_auto(),
                _ => view.h(px(420.)),
            })
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::on_key))
    }
}
