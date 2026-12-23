use super::{Inspector, data::*};
use crate::paths::{session, workspace};
use desktop_core::{Client, ServerError, segment};
use desktop_ui::run;
use gpui::Context;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::time::Instant;

impl Inspector {
    fn fetch<T: DeserializeOwned + Send + 'static>(
        &mut self,
        key: &'static str,
        url: impl Into<String>,
        cx: &mut Context<Self>,
        apply: impl FnOnce(&mut WorkspaceData, T) + 'static,
    ) {
        let url = url.into();
        self.request(
            key,
            cx,
            move |client| async move { client.get::<T>(&url).await },
            move |this, result| apply(&mut this.data, result),
        );
    }

    fn request<T: Send + 'static, F: Future<Output = anyhow::Result<T>> + Send + 'static>(
        &mut self,
        key: &'static str,
        cx: &mut Context<Self>,
        work: impl FnOnce(Client) -> F,
        apply: impl FnOnce(&mut Self, T) + 'static,
    ) {
        if self.loading.contains_key(key) {
            return;
        }
        let task = run(cx, work(self.client.clone()), move |this, result, _| {
            this.loading.remove(key);
            this.errors.remove(key);
            match result {
                Ok(value) => apply(this, value),
                Err(err)
                    if err
                        .downcast_ref::<ServerError>()
                        .is_some_and(|e| e.status.as_u16() == 501) => {}
                Err(err) => {
                    this.errors.insert(key, err.to_string());
                }
            }
        });
        self.loading.insert(key, task);
    }

    pub(super) fn load_info(&mut self, cx: &mut Context<Self>) {
        self.fetch("Machine", "/v1/info", cx, |data, value| {
            data.machine = Some(value)
        });
        self.fetch("Workspaces", "/v1/workspace-snapshot", cx, |data, value| {
            data.catalog = value
        });
        self.fetch("Projects", "/v1/projects", cx, |data, value| {
            data.projects = value
        });
        if !self.workspace_id.is_empty() {
            self.fetch(
                "Size",
                workspace(&self.workspace_id, "size"),
                cx,
                |data, value: Size| data.size = value.bytes,
            );
            self.fetch(
                "Git",
                workspace(&self.workspace_id, "git?pullRequest=true"),
                cx,
                |data, value| data.git = value,
            );
            self.load_changes(cx);
        }
        if let Some(id) = self.session_id.as_deref() {
            let query = format!("/v1/plugins/events/subscriptions?sessionId={}", segment(id));
            self.fetch("Subscriptions", query, cx, |data, value: Subscriptions| {
                data.subscriptions = value.subscriptions
            });
            self.fetch("Sessions", "/v1/sessions", cx, |data, value| {
                data.sessions = value
            });
        }
        self.load_tasks(cx);
    }

    pub(super) fn load_changes(&mut self, cx: &mut Context<Self>) {
        if self.workspace_id.is_empty() {
            return;
        }
        self.fetch(
            "Changes",
            workspace(&self.workspace_id, "files"),
            cx,
            |data, value| data.changes = value,
        );
        self.fetch(
            "Mirrors",
            workspace(&self.workspace_id, "mirrors"),
            cx,
            |data, value: Items<Mirror>| data.mirrors = value.items,
        );
    }

    pub(super) fn load_tasks(&mut self, cx: &mut Context<Self>) {
        if !self.workspace_id.is_empty() {
            self.fetch(
                "Commands",
                workspace(&self.workspace_id, "exec-tasks"),
                cx,
                |data, value: Items<Command>| data.commands = value.items,
            );
        }
        if let Some(id) = self.session_id.clone() {
            self.fetch("Jobs", session(&id, "jobs"), cx, |data, value: Jobs| {
                data.jobs = value.jobs
            });
            self.transcript(&id, cx);
        }
    }

    fn transcript(&mut self, id: &str, cx: &mut Context<Self>) {
        self.fetch(
            "Tasks",
            session(id, "transcript?limit=1"),
            cx,
            |data, value: Transcript| {
                data.tasks = value.background_tasks;
                data.usage = value.usage;
            },
        );
    }

    pub(super) fn load_harness(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.session_id.clone() else {
            return;
        };
        self.fetch("Usage", session(&id, "usage-limits"), cx, |data, value| {
            data.limits = value
        });
        self.fetch(
            "Context",
            session(&id, "context"),
            cx,
            |data, value: Option<SessionContext>| data.context = value,
        );
        self.transcript(&id, cx);
    }

    pub(super) fn load_stats(&mut self, cx: &mut Context<Self>) {
        if self.data.machine.is_none() {
            self.fetch("Machine", "/v1/info", cx, |data, value| {
                data.machine = Some(value)
            });
        }
        self.request(
            "Stats",
            cx,
            |client| async move {
                let start = Instant::now();
                let latency = client
                    .get::<Value>("/v1/health")
                    .await
                    .ok()
                    .map(|_| start.elapsed().as_millis());
                let stats = client.get::<Stats>("/v1/machine/stats").await?;
                Ok((latency, stats))
            },
            |this, (latency, stats)| {
                this.data.latency = latency.or(this.data.latency);
                this.data.stats = Some(stats);
            },
        );
    }

    pub(super) fn load_output(&mut self, key: String, cx: &mut Context<Self>) {
        let url = format!("{key}/output");
        self.request(
            "Output",
            cx,
            move |client| async move { client.get::<Lines>(&url).await },
            move |this, result| {
                if this.detail.as_ref() == Some(&key) {
                    this.output = Some(result.lines.join("\n"));
                }
            },
        );
    }
}
