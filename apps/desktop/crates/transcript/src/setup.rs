pub(super) mod live;

use crate::{TranscriptPane, api::Resource, feed::Request, output::Output, rows::Line};
use chrono::{DateTime, Utc};
use desktop_ui::{column, icon, row};
use gpui::{AnyElement, Context, div, prelude::*, px};
use gpui_component::{ActiveTheme, IconName};
use serde::Deserialize;
use std::sync::Arc;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Setup {
    pub id: String,
    kind: String,
    state: String,
    created_at: String,
    duration_ms: Option<f64>,
    message: Option<String>,
    pub after_item_id: Option<String>,
    pub resource: Option<Resource>,
    #[serde(default)]
    lines: Vec<String>,
    #[serde(skip)]
    pub logs: Option<Arc<Output>>,
}

impl Setup {
    pub fn prepare(mut self, old: &[Arc<Setup>]) -> Arc<Self> {
        if !self.lines.is_empty() {
            self.logs = Some(Arc::new(Output::new("Logs", self.lines.join("\n"), "")));
            self.lines.clear();
        } else if self.resource.is_some() {
            self.logs = old
                .iter()
                .find(|s| s.resource == self.resource)
                .and_then(|s| s.logs.clone());
        }
        Arc::new(self)
    }

    pub fn running(&self) -> bool {
        self.state != "completed" && self.state != "failed"
    }

    fn title(&self, now: DateTime<Utc>) -> String {
        let millis = if self.running() {
            let start = self.created_at.parse::<DateTime<Utc>>().unwrap_or(now);
            (now - start).num_milliseconds() as f64
        } else {
            self.duration_ms.unwrap_or_default()
        };
        title(&self.kind, &self.state, millis)
    }

    pub fn expanded(&self, pane: &TranscriptPane) -> bool {
        pane.disclosure
            .sections
            .get(&self.id)
            .copied()
            .unwrap_or(self.state == "failed")
    }

    pub fn request(&self, pane: &TranscriptPane) -> Option<Request> {
        if self.logs.is_some() || !self.expanded(pane) {
            return None;
        }
        self.resource.clone().map(Request::Log)
    }
}

fn title(kind: &str, state: &str, millis: f64) -> String {
    let (active, completed, failed) = match kind {
        "project.setup" => (
            "Setting up project",
            "Set up project",
            "Could not set up project",
        ),
        "sandbox.restore" => (
            "Restoring sandbox",
            "Restored sandbox",
            "Could not restore sandbox",
        ),
        _ => (
            "Setting up worktree",
            "Set up worktree",
            "Could not set up worktree",
        ),
    };
    if state == "failed" {
        return failed.into();
    }
    if state != "completed" {
        return format!("{active}…  {}", duration(millis.max(0.) as i64 / 1000));
    }
    if millis < 1000. {
        return format!("{completed} in a moment");
    }
    format!(
        "{completed} in {}",
        duration((millis / 1000.).round() as i64)
    )
}

fn duration(seconds: i64) -> String {
    if seconds < 60 {
        format!("{seconds}s")
    } else {
        format!("{}m {}s", seconds / 60, seconds % 60)
    }
}

impl TranscriptPane {
    pub(crate) fn setup(&self, s: &Setup, cx: &mut Context<Self>) -> AnyElement {
        let expanded = s.expanded(self);
        let failed = s.state == "failed";
        let title = row()
            .gap(px(6.))
            .text_size(px(12.))
            .text_color(cx.theme().muted_foreground)
            .when(failed, |d| {
                d.text_color(cx.theme().warning)
                    .child(icon(IconName::TriangleAlert, 13.))
            })
            .child(s.title(Utc::now()));
        if s.logs.is_none() && s.resource.is_none() && !failed {
            return title.into_any_element();
        }
        let id = s.id.clone();
        let mut stack = column().gap(px(10.)).min_w_0().w_full().child(
            title
                .id("setup-toggle")
                .cursor_pointer()
                .child(icon(
                    if expanded {
                        IconName::ChevronDown
                    } else {
                        IconName::ChevronRight
                    },
                    11.,
                ))
                .on_click(cx.listener(move |pane, _, _, cx| {
                    pane.disclosure.sections.insert(id.clone(), !expanded);
                    if let Some(index) = pane
                        .rows
                        .iter()
                        .position(|l| matches!(l,Line::Setup(a) if a.id==id))
                    {
                        pane.list.remeasure_items(index..index + 1);
                    }
                    pane.project(cx);
                })),
        );
        if expanded {
            if failed {
                stack = stack.child(
                    div()
                        .text_color(cx.theme().danger)
                        .child(s.message.clone().unwrap_or_else(|| "Setup failed".into())),
                );
            }
            if let Some(request) = s.request(self) {
                stack = stack.child(self.load_control(request, "Load logs", cx));
            }
            if let Some(logs) = &s.logs {
                stack = stack.child(self.output(format!("logs:{}", s.id), logs, s.running(), cx));
            }
        }
        stack.into_any_element()
    }
}
