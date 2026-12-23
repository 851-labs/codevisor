use super::{Inspector, InspectorEvent, data::Job};
use crate::{paths, widgets::*};
use desktop_core::segment;
use desktop_ui::{column, icon, muted, row, run};
use gpui::{prelude::*, *};
use gpui_component::ActiveTheme;
use gpui_kit_assets::IconName as I;
use serde_json::{Value, json};

struct Activity<'a> {
    key: String,
    description: &'a str,
    status: String,
    session: Option<&'a str>,
    command: Option<&'a str>,
    output: bool,
    stop: Option<&'static str>,
    job: Option<&'a Job>,
}

impl Inspector {
    pub(super) fn activities(&self, cards: &mut Vec<Div>, cx: &Context<Self>) {
        let mut rows = Vec::new();
        if let Some(id) = &self.session_id {
            for task in &self.data.tasks {
                rows.push(self.activity(
                    Activity {
                        key: paths::session(id, &format!("tasks/{}", segment(&task.id))),
                        description: &task.description,
                        status: task.status.clone(),
                        session: Some(id),
                        command: task.command.as_deref(),
                        output: task.has_output,
                        stop: task.can_stop.then_some("stop"),
                        job: None,
                    },
                    cx,
                ));
            }
        }
        for command in &self.data.commands {
            rows.push(self.activity(
                Activity {
                    key: paths::workspace(
                        &self.workspace_id,
                        &format!("exec-tasks/{}", segment(&command.task_id)),
                    ),
                    description: &command.description,
                    status: format!("Running · {}", command.machine.name),
                    session: Some(&command.session_id),
                    command: Some(&command.command),
                    output: true,
                    stop: Some("stop"),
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
                            key: format!("/v1/jobs/{}", segment(&job.job_id)),
                            description: &job.description,
                            status: format!("{} · {:.1}s", job.state, job.elapsed_ms / 1000.),
                            session: self.session_id.as_deref(),
                            command: None,
                            output: false,
                            stop: (job.state == "running").then_some("cancel"),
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
        let read_output = item.output;
        let glyph = if item.job.is_some() {
            I::Workflow
        } else {
            I::Terminal
        };
        let head = row()
            .id(key.clone())
            .w_full()
            .min_w_0()
            .gap(px(8.))
            .cursor_pointer()
            .hover(|s| s.text_color(cx.theme().link))
            .child(icon(glyph, 15.))
            .child(
                column()
                    .min_w_0()
                    .flex_1()
                    .gap(px(2.))
                    .child(label(item.description.to_string()))
                    .child(muted(item.status, cx).truncate().text_size(px(11.))),
            )
            .child(icon(
                if expanded {
                    I::ChevronDown
                } else {
                    I::ChevronRight
                },
                12.,
            ))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.loading.remove("Output");
                this.errors.remove("Output");
                this.output = None;
                this.detail = (!expanded).then(|| key.clone());
                if !expanded && read_output {
                    this.load_output(key.clone(), cx);
                }
                cx.notify();
            }));
        let mut body = column().w_full().gap(px(6.)).child(head);
        if !expanded {
            return body.into_any_element();
        }
        let mut controls = row().gap(px(5.)).flex_wrap();
        if let Some(session) = item.session {
            controls = controls.child(
                self.event(
                    "show-chat",
                    InspectorEvent::OpenSession(session.to_owned()),
                    cx,
                )
                .w_auto()
                .child(icon(I::MessageSquare, 12.))
                .child("Show in Chat"),
            );
        }
        if let Some(action) = item.stop {
            let url = format!("{}/{action}", item.key);
            let title = if action == "cancel" {
                "Cancel job"
            } else {
                "Stop task"
            };
            controls = controls.child(
                button("stop", title, true, cx)
                    .text_color(cx.theme().danger)
                    .on_click(cx.listener(move |this, _, win, cx| {
                        this.confirm(url.clone(), title, false, win, cx)
                    })),
            );
        }
        if let Some(command) = item.command {
            body = body.child(self.output_block("command", command, cx));
        }
        if item.output {
            let output = self
                .output
                .as_deref()
                .unwrap_or(if self.loading.contains_key("Output") {
                    "Loading output…"
                } else {
                    "No output available."
                });
            body = body.child(self.output_block("output", output, cx));
        }
        if let Some(job) = item.job {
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
            if !job.output_path.is_empty() {
                controls = controls.child(
                    self.event(
                        "job-output",
                        InspectorEvent::OpenFile(job.output_path.clone()),
                        cx,
                    )
                    .w_auto()
                    .child(icon(I::FileText, 12.))
                    .child("Open Output"),
                );
            }
        }
        body.child(controls).into_any_element()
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
                    .child(preview.to_owned()),
            )
            .child(
                tool(format!("copy-{id}"), I::Copy, "Copy", cx)
                    .on_click(move |_, _, cx| copy(value.clone(), cx)),
            )
    }

    pub(super) fn remove(
        &self,
        url: String,
        title: &'static str,
        cx: &Context<Self>,
    ) -> Stateful<Div> {
        tool(url.clone(), I::Trash, title, cx).on_click(
            cx.listener(move |this, _, win, cx| this.confirm(url.clone(), title, true, win, cx)),
        )
    }

    fn confirm(
        &mut self,
        url: String,
        title: &'static str,
        delete: bool,
        win: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if self.pending.is_some() {
            return;
        }
        let action = if delete { "Remove" } else { title };
        let answer = win.prompt(
            PromptLevel::Warning,
            title,
            None,
            &[
                PromptButton::Cancel("Go Back".into()),
                PromptButton::Other(action.into()),
            ],
            cx,
        );
        self.pending = Some(url.clone());
        cx.spawn(async move |weak, cx| {
            let accepted = matches!(answer.await, Ok(1));
            let _ = weak.update(cx, |this, cx| {
                if !accepted {
                    this.pending = None;
                    cx.notify();
                    return;
                }
                let client = this.client.clone();
                run(
                    cx,
                    async move {
                        if delete {
                            client.delete::<Value>(&url).await
                        } else {
                            client.post::<Value>(&url, &json!({})).await
                        }
                    },
                    |this, result, cx| {
                        this.pending = None;
                        this.errors.remove("Action");
                        if let Err(err) = result {
                            this.errors.insert("Action", err.to_string());
                        } else {
                            this.detail = None;
                            this.output = None;
                            this.loading.clear();
                            this.refresh(cx);
                        }
                    },
                )
                .detach();
            });
        })
        .detach();
    }
}

fn tail(text: &str, limit: usize) -> &str {
    &text[text.ceil_char_boundary(text.len().saturating_sub(limit))..]
}

#[cfg(test)]
mod tests {
    use super::tail;
    #[test]
    fn tail_preserves_complete_characters() {
        assert_eq!(tail("日志 42", 5), " 42");
        assert_eq!(tail("short", 20), "short");
    }
}
