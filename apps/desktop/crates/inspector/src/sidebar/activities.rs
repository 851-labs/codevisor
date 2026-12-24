mod actions;
mod presentation;
mod selection;
#[cfg(test)]
mod tests;

use super::{
    Inspector, InspectorEvent,
    clients::{Scope, TaskRoute},
    data::{Background, Command, Job},
};
use crate::{paths, widgets::*};
use chrono::Utc;
use desktop_core::segment;
use desktop_ui::{column, icon, muted, row};
use gpui::{prelude::*, *};
use gpui_component::{
    ActiveTheme, Sizable,
    button::{Button, ButtonVariants},
    label::Label,
    popover::Popover,
};
use gpui_kit_assets::IconName as I;
use presentation::{elapsed, status_title, task_icon};
use selection::Controls;

#[derive(Clone, Eq, PartialEq)]
pub(super) struct ActivityKey {
    pub(super) scope: Scope,
    pub(super) path: String,
}

struct Activity<'a> {
    key: ActivityKey,
    description: &'a str,
    status: String,
    glyph: I,
    started_at: Option<&'a str>,
    destination: Option<InspectorEvent>,
    command: Option<&'a str>,
    controls: Controls,
    job: Option<&'a Job>,
}

impl Background {
    fn key(&self, route: &TaskRoute) -> ActivityKey {
        ActivityKey {
            scope: Scope::Tasks(route.clone()),
            path: paths::session(&route.session, &format!("tasks/{}", segment(&self.id))),
        }
    }

    fn destination(&self, route: &TaskRoute) -> Option<InspectorEvent> {
        let tool_use_id = self
            .tool_use_id
            .as_ref()
            .filter(|id| !id.trim().is_empty())?;
        Some(InspectorEvent::ShowInChat {
            session_id: route.session.clone(),
            tool_use_id: tool_use_id.clone(),
        })
    }
}

impl Command {
    fn key(&self, workspace: &str) -> ActivityKey {
        ActivityKey {
            scope: Scope::Workspace,
            path: paths::workspace(workspace, &format!("exec-tasks/{}", segment(&self.task_id))),
        }
    }
}

impl Job {
    fn key(&self) -> ActivityKey {
        ActivityKey {
            scope: Scope::Chat,
            path: format!("/v1/jobs/{}", segment(&self.job_id)),
        }
    }
}

impl Inspector {
    pub(super) fn activities(&self, cards: &mut Vec<Div>, cx: &Context<Self>) {
        let mut rows = Vec::new();
        if let Some(route) = self.clients.task_route() {
            for task in &self.data.tasks {
                rows.push(self.activity(
                    Activity {
                        key: task.key(route),
                        description: &task.description,
                        status: status_title(&task.status),
                        glyph: task_icon(task.task_type.as_deref()),
                        started_at: task.started_at.as_deref(),
                        destination: task.destination(route),
                        command: task.command.as_deref(),
                        controls: task.controls(),
                        job: None,
                    },
                    cx,
                ));
            }
        }
        for command in &self.data.commands {
            let local = self
                .data
                .machine
                .as_ref()
                .is_some_and(|machine| machine.id == command.machine.machine_id);
            rows.push(self.activity(
                Activity {
                    key: command.key(&self.workspace_id),
                    description: &command.description,
                    status: if local {
                        "Running".into()
                    } else {
                        format!("Running · {}", command.machine.name)
                    },
                    glyph: if local { I::Terminal } else { I::Monitor },
                    started_at: command.started_at.as_deref(),
                    destination: None,
                    command: Some(&command.command),
                    controls: Controls::COMMAND,
                    job: None,
                },
                cx,
            ));
        }
        if !rows.is_empty() {
            cards.push(self.card("Tasks", rows, cx));
        }
        if !self.data.jobs.is_empty() {
            let jobs = self
                .data
                .jobs
                .iter()
                .map(|job| {
                    self.activity(
                        Activity {
                            key: job.key(),
                            glyph: I::Workflow,
                            started_at: None,
                            description: &job.description,
                            status: format!("{} · {:.1}s", job.state, job.elapsed_ms / 1000.),
                            destination: self.session_id.clone().map(InspectorEvent::OpenSession),
                            command: None,
                            controls: job.controls(),
                            job: Some(job),
                        },
                        cx,
                    )
                })
                .collect();
            cards.push(self.card("Jobs", jobs, cx));
        }
    }

    fn activity(&self, item: Activity<'_>, cx: &Context<Self>) -> AnyElement {
        let key = item.key.clone();
        let expanded = self.detail.as_ref() == Some(&key);
        let time = item.started_at.and_then(|date| elapsed(date, Utc::now()));
        let trigger = item.trigger(time.as_deref(), cx);
        if item.job.is_some() {
            return column()
                .gap(px(6.))
                .child(trigger.on_click(cx.listener(move |this, _, _, cx| {
                    this.select_activity(&key, !expanded, cx);
                })))
                .when(expanded, |s| {
                    s.child(self.details_for_activity(item, time, cx))
                })
                .into_any_element();
        }
        Popover::new(format!("task-details-{}", key.path))
            .anchor(Anchor::RightCenter)
            .arrow(true)
            .trigger_style(StyleRefinement::default().w_full().min_w_0())
            .trigger(trigger)
            .open(expanded)
            .w(px(360.))
            .p(px(14.))
            .rounded(px(12.))
            .when(expanded, |popup| {
                popup.child(self.details_for_activity(item, time, cx))
            })
            .on_open_change(cx.listener(move |this, shown: &bool, _, cx| {
                this.select_activity(&key, *shown, cx);
            }))
            .into_any_element()
    }

    fn details_for_activity(
        &self,
        item: Activity<'_>,
        time: Option<String>,
        cx: &Context<Self>,
    ) -> Div {
        let mut body = column().w_full().gap(px(10.)).text_size(px(12.));
        if item.job.is_none() {
            body = body.child(
                row()
                    .gap(px(7.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .child(icon(item.glyph, 15.))
                    .child(label(item.description.to_owned())),
            );
        }
        if let Some(command) = item.command {
            body = body.child(self.output_block("command", command, cx));
        }
        if item.job.is_none() {
            body = body.child(
                row()
                    .gap(px(6.))
                    .child(muted(item.status.clone(), cx))
                    .when_some(time, |line, time| {
                        line.child(muted(format!("· {time}"), cx))
                    }),
            );
        }
        if item.controls.output
            && let Some(output) = self.output.as_deref().filter(|s| !s.is_empty())
        {
            body = body.child(self.output_block("output", output, cx));
        }
        if let Some(job) = item.job {
            body = body.child(self.job_details(job, cx));
        }
        body.child(self.activity_buttons(&item, cx))
    }

    fn activity_buttons(&self, item: &Activity<'_>, cx: &Context<Self>) -> Div {
        let mut controls = row().w_full().gap(px(5.)).flex_wrap();
        if let Some(destination) = item.destination.clone() {
            let key = item.key.clone();
            let title = match &destination {
                InspectorEvent::ShowInChat { .. } => "Show in Chat",
                _ => "Open Chat",
            };
            controls = controls.child(
                row()
                    .id("show-chat")
                    .focusable()
                    .tab_stop(true)
                    .role(Role::Button)
                    .aria_label(title)
                    .cursor_pointer()
                    .gap(px(5.))
                    .hover(|s| s.text_color(cx.theme().link))
                    .child(icon(I::MessageSquare, 12.))
                    .child(title)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if !this.showing(&key) {
                            return;
                        }
                        this.close_activity();
                        this.emit_scoped(key.scope.clone(), destination.clone(), cx);
                        cx.notify();
                    })),
            );
        }
        controls = controls.child(div().flex_1());
        if item.controls.stop {
            let key = item.key.clone();
            let (action, title) = if item.job.is_some() {
                ("cancel", "Cancel job")
            } else {
                ("stop", "Stop")
            };
            let url = format!("{}/{action}", item.key.path);
            controls = controls.child(
                button("stop", title, true, cx)
                    .focusable()
                    .tab_stop(true)
                    .text_color(cx.theme().danger)
                    .on_click(cx.listener(move |this, _, win, cx| {
                        if this.can_stop(&key) {
                            this.confirm(Some(key.clone()), url.clone(), title, win, cx)
                        }
                    })),
            );
        }
        if let Some(job) = item.job.filter(|j| !j.output_path.is_empty()) {
            controls = controls.child(
                self.scoped_event(
                    item.key.scope.clone(),
                    "job-output",
                    InspectorEvent::OpenFile(job.output_path.clone()),
                    cx,
                )
                .w_auto()
                .child(icon(I::FileText, 12.))
                .child("Open Output"),
            );
        }
        controls
    }

    fn job_details(&self, job: &Job, cx: &Context<Self>) -> Div {
        let mut body = column().w_full().gap(px(6.));
        if let Some(progress) = &job.progress {
            body = body.child(muted(progress.clone(), cx));
        }
        if !job.running.is_empty() {
            body = body.child(muted(job.running.join(", "), cx));
        }
        if !job.logs.is_empty() {
            body = body.child(self.output_block("logs", &job.logs.join("\n"), cx));
        }
        if let Some(error) = &job.error {
            body = body.child(div().text_color(cx.theme().danger).child(error.clone()));
        }
        if let Some(result) = &job.result {
            body = body.child(self.output_block("result", &result.to_string(), cx));
        }
        body
    }

    pub(super) fn close_activity(&mut self) {
        self.clear_output();
        self.detail = None;
    }

    fn clear_output(&mut self) {
        self.loading.remove("Output");
        self.errors.remove("Output");
        self.output = None;
    }

    fn output_block(&self, id: &'static str, value: &str, cx: &Context<Self>) -> Div {
        let value = value.to_owned();
        let preview = tail(&value, 8192);
        row()
            .items_start()
            .gap(px(3.))
            .rounded(px(5.))
            .bg(cx.theme().background)
            .p(px(5.))
            .child(
                div()
                    .id(id)
                    .flex_1()
                    .min_w_0()
                    .max_h(px(180.))
                    .overflow_scroll()
                    .font_family(cx.theme().mono_font_family.clone())
                    .text_size(px(11.))
                    .child(
                        Label::new(preview.to_owned())
                            .id(format!("task-text-{id}"))
                            .selectable(true),
                    ),
            )
            .child(
                tool(format!("copy-{id}"), I::Copy, "Copy", cx)
                    .on_click(move |_, _, cx| copy(value.clone(), cx)),
            )
    }
}

impl Activity<'_> {
    fn trigger(&self, time: Option<&str>, cx: &App) -> Button {
        let title = self.description.to_owned();
        let summary = if self.job.is_some() {
            Some(self.status.as_str())
        } else {
            time
        };
        Button::new(self.key.path.clone())
            .ghost()
            .small()
            .w_full()
            .h(px(20.))
            .px_0()
            .accessibility_label(title.clone())
            .tooltip(if self.job.is_some() {
                "Show Job Details"
            } else {
                "Show Task Details"
            })
            .child(
                row()
                    .min_w_0()
                    .w_full()
                    .gap(px(8.))
                    .child(
                        row()
                            .w(px(20.))
                            .flex_none()
                            .justify_center()
                            .text_color(cx.theme().muted_foreground)
                            .child(icon(self.glyph, 15.)),
                    )
                    .child(label(title).text_size(px(12.)))
                    .when_some(summary, |s, text| {
                        s.child(muted(text.to_owned(), cx).text_size(px(11.)))
                    }),
            )
    }
}

fn tail(text: &str, limit: usize) -> &str {
    &text[text.ceil_char_boundary(text.len().saturating_sub(limit))..]
}
