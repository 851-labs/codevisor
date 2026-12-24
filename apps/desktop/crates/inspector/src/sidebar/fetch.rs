use super::{Inspector, activities::ActivityKey, clients::Scope, data::*};
use crate::paths::{session, workspace};
use desktop_core::{Client, ServerError};
use desktop_ui::run;
use gpui::Context;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::time::Instant;

impl Inspector {
    fn fetch<T: DeserializeOwned + Send + 'static>(
        &mut self,
        scope: Scope,
        key: &'static str,
        url: impl Into<String>,
        cx: &mut Context<Self>,
        apply: impl FnOnce(&mut WorkspaceData, T) + 'static,
    ) {
        let url = url.into();
        self.request(
            scope,
            key,
            cx,
            move |client| async move { client.get::<T>(&url).await },
            move |this, result, _| {
                apply(&mut this.data, result);
                this.reconcile_activity();
            },
        );
    }

    pub(super) fn request<
        T: Send + 'static,
        F: Future<Output = anyhow::Result<T>> + Send + 'static,
    >(
        &mut self,
        scope: Scope,
        key: &'static str,
        cx: &mut Context<Self>,
        work: impl FnOnce(Client) -> F,
        apply: impl FnOnce(&mut Self, T, &mut Context<Self>) + 'static,
    ) {
        if self.loading.contains_key(key) {
            return;
        }
        let Some(client) = self.clients.client(&scope) else {
            return;
        };
        let tab = self.tab;
        let task = run(cx, work(client), move |this, result, cx| {
            if this.tab != tab || this.clients.client(&scope).is_none() {
                return;
            }
            this.loading.remove(key);
            this.errors.remove(key);
            match result {
                Ok(value) => apply(this, value, cx),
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
        let runner = self.clients.workspace.is_runner();
        let shared_navigation = runner && !self.clients.split();
        if runner {
            self.load_runner_workspace(shared_navigation, cx);
        } else {
            self.load_server_workspace(cx);
        }
        if self.session_id.is_some() {
            self.load_subscriptions(cx);
            if !shared_navigation {
                self.fetch(
                    Scope::Chat,
                    "Sessions",
                    "/v1/sessions",
                    cx,
                    |data, value| data.sessions = value,
                );
            }
        }
        self.load_tasks(cx);
    }

    fn load_server_workspace(&mut self, cx: &mut Context<Self>) {
        self.load_debug(cx);
        self.fetch(
            Scope::Workspace,
            "Machine",
            "/v1/info",
            cx,
            |data, value| data.machine = Some(value),
        );
        self.fetch(
            Scope::Workspace,
            "Workspaces",
            "/v1/workspace-snapshot",
            cx,
            |data, value| data.catalog = value,
        );
        self.fetch(
            Scope::Workspace,
            "Projects",
            "/v1/projects",
            cx,
            |data, value| data.projects = value,
        );
        if !self.workspace_id.is_empty() {
            self.fetch(
                Scope::Workspace,
                "Size",
                workspace(&self.workspace_id, "size"),
                cx,
                |data, value: Size| data.size = value.bytes,
            );
            self.fetch(
                Scope::Workspace,
                "Git",
                workspace(&self.workspace_id, "git?pullRequest=true"),
                cx,
                |data, value| data.git = Some(value),
            );
            self.load_changes(cx);
        }
    }

    pub(super) fn load_changes(&mut self, cx: &mut Context<Self>) {
        if self.clients.workspace.is_runner() || self.workspace_id.is_empty() {
            return;
        }
        self.fetch(
            Scope::Workspace,
            "Changes",
            workspace(&self.workspace_id, "files"),
            cx,
            |data, value| data.changes = value,
        );
        self.fetch(
            Scope::Workspace,
            "Mirrors",
            workspace(&self.workspace_id, "mirrors"),
            cx,
            |data, value: Items<Mirror>| data.mirrors = value.items,
        );
    }

    pub(super) fn load_tasks(&mut self, cx: &mut Context<Self>) {
        self.load_commands(cx);
        self.load_session_activity(cx);
    }

    pub(super) fn load_commands(&mut self, cx: &mut Context<Self>) {
        if !self.clients.workspace.is_runner() && !self.workspace_id.is_empty() {
            self.fetch(
                Scope::Workspace,
                "Commands",
                workspace(&self.workspace_id, "exec-tasks"),
                cx,
                |data, value: Items<Command>| data.commands = value.items,
            );
        }
    }

    pub(super) fn load_session_activity(&mut self, cx: &mut Context<Self>) {
        if !self.clients.chat.is_runner()
            && let Some(id) = self.session_id.clone()
        {
            self.fetch(
                Scope::Chat,
                "Jobs",
                session(&id, "jobs"),
                cx,
                |data, value: Jobs| data.jobs = value.jobs,
            );
        }
        self.load_background_tasks(cx);
    }

    pub(super) fn load_background_tasks(&mut self, cx: &mut Context<Self>) {
        let Some(route) = self.clients.task_route().cloned() else {
            return;
        };
        let url = session(&route.session, "transcript?limit=1");
        self.request(
            Scope::Tasks(route),
            "Tasks",
            cx,
            move |client| async move {
                let transcript = client.get::<Transcript>(&url).await?;
                Ok(transcript.tasks(client.is_runner()))
            },
            |this, tasks, _| {
                this.data.tasks = tasks;
                this.reconcile_activity();
            },
        );
    }

    pub(super) fn load_harness(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.session_id.clone() else {
            return;
        };
        if !self.clients.chat.is_runner() {
            self.fetch(
                Scope::Chat,
                "Usage",
                session(&id, "usage-limits"),
                cx,
                |data, value| data.limits = value,
            );
            self.fetch(
                Scope::Chat,
                "Context",
                session(&id, "context"),
                cx,
                |data, value: Option<SessionContext>| data.context = value,
            );
        }
        self.fetch(
            Scope::Chat,
            "Transcript",
            session(&id, "transcript?limit=1"),
            cx,
            |data, value: HarnessTranscript| data.usage = value.usage,
        );
    }

    pub(super) fn load_stats(&mut self, cx: &mut Context<Self>) {
        self.request(
            Scope::Workspace,
            "Stats",
            cx,
            |client| async move {
                let start = Instant::now();
                let latency = client
                    .get::<Value>("/v1/health")
                    .await
                    .ok()
                    .map(|_| start.elapsed().as_secs_f64() * 1000.);
                let stats = client.get::<Stats>("/v1/machine/stats").await?;
                Ok((latency, stats))
            },
            |this, (latency, stats), _| {
                this.data.latency = latency.or(this.data.latency);
                this.data.stats = Some(stats);
            },
        );
    }

    pub(super) fn load_output(&mut self, key: ActivityKey, cx: &mut Context<Self>) {
        let url = format!("{}/output", key.path);
        self.request(
            key.scope.clone(),
            "Output",
            cx,
            move |client| async move { client.get::<Lines>(&url).await },
            move |this, result, _| {
                if this.detail.as_ref() == Some(&key) {
                    this.output = Some(result.lines.join("\n"));
                }
            },
        );
    }
}
