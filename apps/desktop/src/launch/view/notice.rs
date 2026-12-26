use super::{Launcher, Promotion};
use crate::controls::tool;
use desktop_ui::row;
use gpui::{Context, Div, div, prelude::*};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

#[derive(Clone, Copy)]
enum Notice {
    Model,
    Updating,
    Info,
    Sandbox,
    Unavailable,
    Promotion,
    Attachment,
    Send,
    Resume,
    Setup,
}

impl Launcher {
    pub(super) fn notice(&self, cx: &Context<Self>) -> Option<Div> {
        let update = self
            .updating()
            .map(|name| format!("Waiting for {name} to finish updating…"));
        let missing = (self.draft.missing_files(None)
            && !self.busy()
            && !self.attachments.pending())
        .then(|| {
            let reason = self
                .attachments
                .error
                .as_deref()
                .unwrap_or("Attachment preparation was interrupted.");
            format!("{reason} Reattach missing files or dismiss this warning to send without them.")
        });
        let (error, kind) = match &self.promotion {
            _ if self.waiting.is_some() => (update.as_deref()?, Notice::Updating),
            Promotion::Failed(message) => (*message, Notice::Promotion),
            Promotion::Locked => ("This pane has changed. Your draft was kept.", Notice::Info),
            _ if missing.is_some() => (missing.as_deref()?, Notice::Attachment),
            _ if self.attachments.error.is_some() => {
                (self.attachments.error.as_deref()?, Notice::Attachment)
            }
            _ if self.follow_up_too_large() => (
                "The follow-up has too many attachments. Keep up to 10 files per message.",
                Notice::Info,
            ),
            _ if self.checkout_blocker().is_some() && self.routed() => {
                (self.checkout_blocker()?, Notice::Info)
            }
            _ if self.fleet.notice.is_some() => (
                self.fleet.notice.as_deref()?,
                if self.sandbox_unavailable().is_some() && !self.fleet.waiting_for_connection() {
                    Notice::Unavailable
                } else {
                    Notice::Info
                },
            ),
            _ if self.sandbox.message.is_some() => {
                (self.sandbox.message.as_deref()?, Notice::Sandbox)
            }
            _ if self.sandbox_unavailable().is_some() => {
                (self.sandbox_unavailable()?, Notice::Unavailable)
            }
            _ if !self.runner_destination() && self.unsupported_goal() => (
                "Choose a model that supports goals or turn off Goal.",
                Notice::Info,
            ),
            _ if self.send_error.is_some() && self.runner_blocker().is_none() => {
                (self.send_error.as_deref()?, Notice::Send)
            }
            _ if self.draft.identity.runner_staged()
                && self.runner_ready()
                && !self.draft.target.pending() =>
            {
                return None;
            }
            _ if self.error.is_some() => (self.error.as_deref()?, Notice::Setup),
            _ if self.runner_destination() => return None,
            _ if self.sending() && self.draft.target.missing().is_some() => return None,
            _ if self
                .draft
                .target
                .missing()
                .is_some_and(|m| m.source.is_some()) =>
            {
                (
                    "You’ll review Git setup on the original machine before sending.",
                    Notice::Info,
                )
            }
            _ if self.draft.target.missing().is_some() => (
                "Sending will clone this repository on the selected machine. You can review any local env files first.",
                Notice::Info,
            ),
            _ if self
                .selection
                .config()
                .is_some_and(|config| config.model_only()) =>
            {
                (
                    "OpenCode returned settings for another model. This draft will request the selected model with its defaults.",
                    Notice::Model,
                )
            }
            _ if update.is_some() => (update.as_deref()?, Notice::Updating),
            _ if self.draft.slot.is_some()
                && self.draft.sandbox.is_none()
                && self
                    .draft
                    .identity
                    .resumes_worktree(self.draft.target.selection())
                && !self.sending()
                && self.worktree.is_none() =>
            {
                (
                    "Retry checks the existing worktree setup before sending.",
                    Notice::Resume,
                )
            }
            _ if self.draft.slot.is_some()
                && self.draft.identity.created()
                && !self.sending()
                && !self.sandbox.busy()
                && !self.draft.goal =>
            {
                (
                    "Delivery wasn’t confirmed. Retry checks the chat before sending.",
                    Notice::Resume,
                )
            }
            _ => return None,
        };
        let retry = match kind {
            Notice::Unavailable if self.fleet.can_connect() && !self.fleet.loading_catalog() => {
                Some("Refresh sandbox availability")
            }
            Notice::Promotion => Some("Retry preparing chat"),
            Notice::Send | Notice::Resume if self.can_submit(cx) => Some("Retry send"),
            Notice::Setup if self.draft.target.pending() || !self.runner_ready() => {
                Some("Retry loading project")
            }
            Notice::Setup | Notice::Model => Some("Refresh models"),
            _ => None,
        };
        Some(
            row()
                .gap_2()
                .px_2()
                .text_color(
                    if matches!(
                        kind,
                        Notice::Info
                            | Notice::Model
                            | Notice::Sandbox
                            | Notice::Unavailable
                            | Notice::Resume
                            | Notice::Updating
                    ) {
                        cx.theme().muted_foreground
                    } else {
                        cx.theme().danger
                    },
                )
                .child(
                    div()
                        .id("launch-notice")
                        .flex_1()
                        .min_w_0()
                        .when(matches!(kind, Notice::Updating), |status| {
                            status.role(gpui::Role::Status).aria_label(error.to_owned())
                        })
                        .when(matches!(kind, Notice::Attachment), |status| {
                            status.role(gpui::Role::Alert).aria_label(error.to_owned())
                        })
                        .child(error.to_owned()),
                )
                .when_some(self.waiting.as_ref(), |d, hold| {
                    let id = hold.id();
                    d.child(
                        tool("cancel-update-wait", "Cancel Send", IconName::X, cx).on_click(
                            cx.listener(move |this, _, window, cx| {
                                this.cancel_wait(id, window, cx)
                            }),
                        ),
                    )
                })
                .when(matches!(kind, Notice::Unavailable), |d| {
                    d.children(self.sandbox_recovery(cx))
                })
                .when(matches!(kind, Notice::Sandbox), |d| {
                    d.child(
                        tool(
                            "cancel-sandbox",
                            "Stop waiting for sandbox",
                            IconName::X,
                            cx,
                        )
                        .on_click(cx.listener(|this, _, _, cx| this.stop_sandbox_wait(cx))),
                    )
                })
                .when_some(retry, |d, label| {
                    d.child(
                        tool("retry", label, IconName::RefreshCw, cx).on_click(cx.listener(
                            move |this, _, window, cx| match kind {
                                Notice::Unavailable => this.refresh_machines(cx),
                                Notice::Promotion => this.retry_promotion(cx),
                                Notice::Send | Notice::Resume => this.submit(window, cx),
                                Notice::Setup | Notice::Model => this.retry_models(cx),
                                _ => {}
                            },
                        )),
                    )
                })
                .when(
                    matches!(kind, Notice::Attachment | Notice::Send | Notice::Setup),
                    |d| {
                        d.child(
                            tool("dismiss", "Dismiss", IconName::X, cx).on_click(cx.listener(
                                move |this, _, _, cx| {
                                    match kind {
                                        Notice::Attachment => {
                                            this.attachments.error = None;
                                            if !this.busy()
                                                && this.draft.expected_files.take().is_some()
                                            {
                                                this.send_error = None;
                                                this.save_draft(cx);
                                            }
                                        }
                                        Notice::Send => {
                                            this.send_error = None;
                                            this.worktree = None;
                                        }
                                        Notice::Setup => this.error = None,
                                        _ => {}
                                    }
                                    cx.notify();
                                },
                            )),
                        )
                    },
                ),
        )
    }
}
