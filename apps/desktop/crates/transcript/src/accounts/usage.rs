#[cfg(test)]
mod tests;

use super::Target;
use crate::{TranscriptPane, model::Turn};
use chrono::{DateTime, Local};
use desktop_ui::{column, icon, muted, row};
use gpui::{AnyElement, Context, Task, div, prelude::*, px};
use gpui_component::{
    ActiveTheme,
    button::{Button, ButtonVariants},
};
use gpui_kit_assets::IconName;
use serde::Deserialize;
use std::{sync::Arc, time::Duration};

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AutoResume {
    state: Option<String>,
    resumes_at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CancelAutoResume {
    pub assistant_id: String,
    pub schedule: AutoResume,
}

impl AutoResume {
    pub fn scheduled(&self) -> bool {
        matches!(self.state.as_deref(), None | Some("scheduled"))
    }
    pub fn matches_schedule(&self, other: &Self) -> bool {
        self.scheduled() && other.scheduled() && self.resumes_at == other.resumes_at
    }

    pub(super) fn resuming(&self) -> bool {
        self.state.as_deref() == Some("resuming")
    }

    pub(super) fn update(payload: &serde_json::Value) -> Option<Option<Self>> {
        match payload["state"].as_str()? {
            "cleared" => Some(None),
            "scheduled" | "resuming" | "failed" => Self::deserialize(payload).ok().map(Some),
            _ => None,
        }
    }

    fn reset(&self) -> Option<DateTime<Local>> {
        self.scheduled().then_some(())?;
        Some(
            DateTime::parse_from_rfc3339(self.resumes_at.as_deref()?)
                .ok()?
                .with_timezone(&Local),
        )
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Notice {
    Resuming,
    Failed,
    Inactive,
    Scheduled(String),
}

impl Notice {
    fn new(resume: Option<&AutoResume>, now: DateTime<Local>) -> Self {
        let Some(pending) = resume else {
            return Self::Inactive;
        };
        if pending.resuming() {
            return Self::Resuming;
        }
        if pending.state.as_deref() == Some("failed") {
            return Self::Failed;
        }
        if !pending.scheduled() {
            return Self::Inactive;
        }
        let Some(reset) = pending.reset() else {
            return Self::Scheduled("Resumes automatically when your limit resets.".into());
        };
        if reset <= now {
            return Self::Scheduled("Resuming shortly.".into());
        }
        let day = if reset.date_naive() == now.date_naive() {
            String::new()
        } else if Some(reset.date_naive()) == now.date_naive().succ_opt() {
            " tomorrow".into()
        } else {
            format!(" on {}", reset.format("%b %-d"))
        };
        Self::Scheduled(format!(
            "Resumes automatically{day} at {}.",
            reset.format("%-I:%M %p")
        ))
    }
}

#[derive(Default)]
pub(crate) struct Usage {
    cancellable: Option<CancelAutoResume>,
    reset: Option<DateTime<Local>>,
    clock: Option<Task<()>>,
}

impl TranscriptPane {
    pub fn set_cancel_auto_resume(
        &mut self,
        target: Option<CancelAutoResume>,
        cx: &mut Context<Self>,
    ) {
        if self.usage.cancellable != target {
            self.usage.cancellable = target;
            self.remeasure_error();
            cx.notify();
        }
    }

    pub(crate) fn schedule_usage_update(&mut self, cx: &mut Context<Self>) {
        let reset = self
            .history
            .recovery
            .auto_resume
            .as_ref()
            .and_then(AutoResume::reset)
            .filter(|t| *t > Local::now());
        if self.usage.reset == reset {
            return;
        }
        self.usage.reset = reset;
        self.usage.clock = reset.map(|time| {
            cx.spawn(async move |weak, cx| {
                let mut day = Local::now().date_naive();
                loop {
                    let remaining = (time - Local::now()).to_std().unwrap_or_default();
                    cx.background_executor()
                        .timer(remaining.min(Duration::from_secs(60)))
                        .await;
                    let now = Local::now();
                    if now >= time || day != now.date_naive() {
                        if weak
                            .update(cx, |pane, cx| {
                                pane.remeasure_error();
                                cx.notify()
                            })
                            .is_err()
                            || now >= time
                        {
                            break;
                        }
                        day = now.date_naive();
                    }
                }
            })
        });
    }

    fn cancellation(&self, turn: &Arc<Turn>) -> Option<CancelAutoResume> {
        let target = self.usage.cancellable.as_ref()?;
        if !matches!(
            self.turn_account_target(turn),
            Some(Target::SwitchAccount(_))
        ) || turn.item.id != target.assistant_id
            || turn.item.stop_kind.as_deref() != Some("usageLimit")
            || !self
                .history
                .recovery
                .auto_resume
                .as_ref()?
                .matches_schedule(&target.schedule)
        {
            return None;
        }
        Some(target.clone())
    }

    pub(crate) fn usage_limit(&self, turn: &Arc<Turn>, cx: &Context<Self>) -> AnyElement {
        let notice = Notice::new(self.history.recovery.auto_resume.as_ref(), Local::now());
        let failed = matches!(&notice, Notice::Failed);
        let message = match notice {
            Notice::Resuming => {
                return row()
                    .gap(px(6.))
                    .child(icon(IconName::RefreshCw, 14.))
                    .child(muted("Resuming…", cx))
                    .into_any_element();
            }
            Notice::Failed => "Couldn’t resume.".into(),
            Notice::Inactive => "Won’t resume automatically.".into(),
            Notice::Scheduled(text) => text,
        };
        let button = self.cancellation(turn).map(|target| {
            let turn = turn.clone();
            Button::new("cancel-auto-resume")
                .label("Don’t Resume")
                .ghost()
                .w_full()
                .on_click(cx.listener(move |pane, _, _, cx| {
                    cx.stop_propagation();
                    if !pane.account_covered() && pane.cancellation(&turn).as_ref() == Some(&target)
                    {
                        pane.set_cancel_auto_resume(None, cx);
                        cx.emit(target.clone());
                    }
                }))
        });
        let actions = self.turn_account_target(turn).map(|account| {
            row()
                .w_full()
                .gap(px(8.))
                .children(button.map(|b| div().flex_1().child(b)))
                .child(div().flex_1().child(self.account_button(account, cx)))
        });
        self.surface(520., 12., cx)
            .gap(px(12.))
            .child(
                column()
                    .gap(px(3.))
                    .child(
                        row()
                            .gap(px(6.))
                            .font_weight(gpui::FontWeight::SEMIBOLD)
                            .when(failed, |heading| heading.text_color(cx.theme().danger))
                            .child(icon(IconName::CircleAlert, 14.))
                            .child("Usage limit reached"),
                    )
                    .child(muted(message, cx)),
            )
            .children(actions)
            .into_any_element()
    }
}
