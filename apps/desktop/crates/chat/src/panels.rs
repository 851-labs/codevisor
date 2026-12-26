mod delivery;
mod fallback;
pub(crate) use fallback::FallbackNotice;

use desktop_ui::{Activate, column, icon, row};
use gpui::{AnyElement, Context, Div, FontWeight, Role, div, prelude::*, px};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName;

use crate::{
    ChatPane,
    action::Action,
    controls::{self, tool},
    session::{Goal, Plan},
};

pub(crate) type BotNotice = dyn Fn(&str, &gpui::App) -> Option<AnyElement>;

impl ChatPane {
    pub fn set_bot_notice(
        &mut self,
        render: impl Fn(&str, &gpui::App) -> Option<AnyElement> + 'static,
    ) {
        self.bot_notice = Some(Box::new(render));
    }

    pub(crate) fn panels(&self, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let mut panels = Vec::new();
        let runner = self.api.client.is_runner();
        if let Some(messages) = self.pending_messages(cx) {
            panels.push(messages);
        }
        if let Some(detail) = &self.detail {
            if let Some(plan) = detail
                .session_plan
                .as_ref()
                .filter(|p| p.entries.iter().any(|e| e.status != "completed"))
            {
                panels.push(self.todos(plan, cx).into_any_element());
            }
            if let Some(goal) = &detail.goal
                && !runner
                && !self.bot.conversation()
                && !self.draft.revising()
            {
                panels.push(self.goal_banner(goal, cx).into_any_element());
            }
        }
        if let Some(queue) = self.queue_panel(cx) {
            panels.push(queue.into_any_element());
        }
        if let Some(name) = self.outbox.read(cx).updating() {
            let message = format!("Waiting for {name} to finish updating…");
            panels.push(
                notice_with_icon(message.clone(), IconName::Clock, cx)
                    .id("update-wait")
                    .role(gpui::Role::Status)
                    .aria_label(message)
                    .into_any_element(),
            );
        }
        if self.bot == crate::BotState::Active
            && let Some(render) = &self.bot_notice
        {
            panels.extend(render(&self.session_id, cx));
        }
        if let Some(error) = self.load_error.as_ref().or(self.capability_error.as_ref()) {
            panels.push(
                notice(error.clone(), cx)
                    .child(
                        tool("refresh", IconName::RefreshCw, "Retry", cx).on_click(cx.listener(
                            |this, _, w, cx| {
                                if this.load_error.is_some() {
                                    this.refresh(w, cx);
                                } else {
                                    this.inspect(cx);
                                }
                            },
                        )),
                    )
                    .into_any_element(),
            );
        }
        if let Some(model) = &self.configuration.unavailable
            && self.dismissed_model.as_ref() != Some(model)
        {
            panels.push(
                notice(
                    format!("{model} is no longer available. Select another model."),
                    cx,
                )
                .child(
                    tool("dismiss-model", IconName::X, "Dismiss", cx).on_click(cx.listener(
                        |this, _, _, cx| {
                            this.dismissed_model = this.configuration.unavailable.clone();
                            cx.notify();
                        },
                    )),
                )
                .into_any_element(),
            );
        }
        if let Some(fallback) = self.fallback_notice(cx) {
            panels.push(fallback.into_any_element());
        }
        if let Some(error) = &self.error {
            panels.push(
                notice(error.clone(), cx)
                    .child(
                        tool("dismiss-error", IconName::X, "Dismiss", cx).on_click(cx.listener(
                            |this, _, _, cx| {
                                this.error = None;
                                cx.notify();
                            },
                        )),
                    )
                    .into_any_element(),
            );
        }
        if let Some(message) = self.draft_notice() {
            panels.push(notice(message.into(), cx).into_any_element());
        }
        panels
    }

    fn todos(&self, plan: &Plan, cx: &mut Context<Self>) -> Div {
        let entries = &plan.entries;
        let done = entries.iter().filter(|e| e.status == "completed").count();
        let step = entries
            .iter()
            .find(|e| e.status == "in_progress")
            .or_else(|| entries.iter().find(|e| e.status == "pending"));
        let expanded = self.retention.progress_expanded();
        let title = if expanded {
            "Progress"
        } else {
            step.map_or("", |e| e.content.as_str())
        };
        let arrow = if expanded {
            IconName::ChevronDown
        } else {
            IconName::ChevronRight
        };
        let header = row()
            .id("progress")
            .role(Role::Button)
            .aria_label(format!("Progress, {done} of {} done", entries.len()))
            .aria_expanded(expanded)
            .focusable()
            .tab_stop(true)
            .focus_visible(|s| s.text_color(cx.theme().foreground))
            .cursor_pointer()
            .h(px(24.))
            .gap(px(6.))
            .child(icon(IconName::ListChecks, 13.))
            .child(format!("{done}/{}", entries.len()))
            .child(div().flex_1().truncate().child(title.to_owned()))
            .child(icon(arrow, 11.))
            .on_activate(cx.listener(|this, _, _, cx| {
                this.retention.toggle_progress();
                cx.notify();
            }));
        controls::surface(cx)
            .px(px(12.))
            .py(px(7.))
            .text_size(px(11.))
            .text_color(cx.theme().muted_foreground)
            .child(header)
            .when(expanded, |s| {
                s.child(
                    column()
                        .id("todos")
                        .overflow_y_scroll()
                        .max_h(px(165.))
                        .children(entries.iter().map(|e| {
                            let mark = match e.status.as_str() {
                                "completed" => IconName::CircleCheck,
                                "in_progress" => IconName::CircleDot,
                                _ => IconName::Circle,
                            };
                            row()
                                .py(px(4.))
                                .flex_none()
                                .gap(px(6.))
                                .child(icon(mark, 12.))
                                .child(div().flex_1().child(e.content.clone()))
                        })),
                )
            })
    }

    fn goal_banner(&self, goal: &Goal, cx: &mut Context<Self>) -> Div {
        let paused = goal.status != "active";
        let usage = goal_usage(goal);
        let mut bar = row()
            .gap(px(6.))
            .text_size(px(12.))
            .child(icon(IconName::Target, 13.))
            .child(
                column()
                    .flex_1()
                    .min_w_0()
                    .gap(px(3.))
                    .child(
                        div()
                            .line_clamp(2)
                            .font_weight(FontWeight::MEDIUM)
                            .child(goal.objective.clone()),
                    )
                    .when(!usage.is_empty(), |s| {
                        s.child(
                            div()
                                .text_size(px(11.))
                                .text_color(cx.theme().muted_foreground)
                                .child(usage),
                        )
                    }),
            );
        if self.confirming_clear {
            bar = bar
                .child("Clear this goal?")
                .child(
                    div()
                        .id("confirm")
                        .cursor_pointer()
                        .text_color(cx.theme().danger)
                        .child("Clear Goal")
                        .on_click(cx.listener(|this, _, w, cx| {
                            this.confirming_clear = false;
                            this.execute(Action::ClearGoal, w, cx);
                        })),
                )
                .child(
                    tool("keep-goal", IconName::X, "Cancel", cx).on_click(cx.listener(
                        |this, _, _, cx| {
                            this.confirming_clear = false;
                            cx.notify();
                        },
                    )),
                );
        } else {
            if goal.status != "complete" {
                let (symbol, label) = if paused {
                    (IconName::Play, "Resume goal")
                } else {
                    (IconName::Pause, "Pause goal")
                };
                bar = bar.child(
                    tool("pause-goal", symbol, label, cx)
                        .size(px(20.))
                        .on_click(cx.listener(move |this, _, w, cx| {
                            this.execute(Action::Pause(!paused), w, cx)
                        })),
                );
            }
            bar = bar
                .child(
                    tool("edit-goal", IconName::Pencil, "Edit goal", cx)
                        .size(px(20.))
                        .on_click(cx.listener(|this, _, w, cx| this.edit_goal(w, cx))),
                )
                .child(
                    tool("clear-goal", IconName::X, "Clear goal", cx)
                        .size(px(20.))
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.confirming_clear = true;
                            cx.notify();
                        })),
                );
        }
        controls::surface(cx).p(px(12.)).child(bar)
    }
}

fn notice(text: String, cx: &gpui::App) -> Div {
    notice_with_icon(text, IconName::CircleAlert, cx)
}

fn notice_with_icon(text: String, symbol: IconName, cx: &gpui::App) -> Div {
    row()
        .gap(px(8.))
        .px(px(12.))
        .text_size(px(12.))
        .child(icon(symbol, 14.))
        .child(div().flex_1().line_clamp(3).child(text))
        .text_color(cx.theme().muted_foreground)
}

pub(crate) fn goal_usage(goal: &Goal) -> String {
    let mut parts = Vec::new();
    let count = goal.tokens_used;
    if count > 0 {
        let tokens = match count {
            1_000_000.. => format!("{:.1}M", count as f64 / 1_000_000.).replace(".0M", "M"),
            1_000.. => format!("{:.1}k", count as f64 / 1000.).replace(".0k", "k"),
            _ => count.to_string(),
        };
        parts.push(format!("{tokens} tokens"));
    }
    if goal.time_used_seconds > 0. {
        let seconds = goal.time_used_seconds as u64;
        let minutes = seconds / 60;
        let hours = minutes / 60;
        parts.push(match seconds {
            0..60 => format!("{seconds}s"),
            60..3600 => format!("{minutes}m"),
            3600..86400 if minutes.is_multiple_of(60) => format!("{hours}h"),
            3600..86400 => format!("{hours}h {}m", minutes % 60),
            _ => format!("{}d {}h {}m", hours / 24, hours % 24, minutes % 60),
        });
    }
    parts.join(" · ")
}
