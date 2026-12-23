use std::time::Duration;

use desktop_core::{background, segment};
use desktop_ui::{run, run_in};
use gpui::{Context, Window};
use serde::Deserialize;

use crate::{
    ChatPane,
    config::{Catalog, Configuration, Scope},
    session::Detail,
    slash::{Commands, ComposerSkills},
};

impl ChatPane {
    pub(crate) fn refresh(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.refresh_task.is_some() {
            self.reload = true;
            return;
        }
        let api = self.api.clone();
        self.refresh_task = Some(run_in(
            window,
            cx,
            async move { api.client.get::<Detail>(&api.path).await },
            |this, result, window, cx| {
                this.refresh_task = None;
                match result {
                    Ok(detail) => {
                        this.load_error = None;
                        if this
                            .detail
                            .as_ref()
                            .is_none_or(|prior| prior.event_cursor <= detail.event_cursor)
                        {
                            this.apply_detail(detail, window, cx);
                        }
                    }
                    Err(err) => this.load_error = Some(err.to_string()),
                }
                if std::mem::take(&mut this.reload) {
                    this.refresh(window, cx);
                }
            },
        ));
    }

    fn apply_detail(&mut self, detail: Detail, window: &mut Window, cx: &mut Context<Self>) {
        let scope = Scope::new(&detail);
        let first = self.detail.is_none();
        if self
            .detail
            .as_ref()
            .and_then(|d| d.goal.as_ref())
            .map(|g| &g.objective)
            != detail.goal.as_ref().map(|g| &g.objective)
        {
            self.confirming_clear = false;
        }
        if self.history.update(&detail) {
            self.recall_task = None;
        }
        self.transcript.update(cx, |pane, cx| {
            pane.sync_question(detail.event_cursor, detail.approvals(), cx);
        });
        self.outbox
            .update(cx, |outbox, cx| outbox.reconcile(&detail, cx));
        self.detail = Some(detail);
        if first {
            self.check_bot(window, cx);
            if self.menu.kind == Some(crate::menu::Kind::Slash) {
                self.refresh_skills(cx);
            }
        }
        if self.scope.as_ref() != Some(&scope) {
            self.scope = Some(scope);
            self.inspect(cx);
        }
        self.rebuild_configuration(cx);
    }

    fn check_bot(&self, window: &Window, cx: &mut Context<Self>) {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Bot {
            session_id: String,
        }
        let client = self.api.client.clone();
        let id = self.session_id.clone();
        cx.spawn_in(window, async move |weak, cx| {
            let result = background(async move {
                let bots = client.get::<Vec<Bot>>("/v1/bots").await?;
                Ok(bots.iter().any(|b| b.session_id.eq_ignore_ascii_case(&id)))
            })
            .await;
            if matches!(result, Ok(true)) {
                let _ = weak.update_in(cx, |this, window, cx| {
                    this.is_bot = true;
                    this.transcript
                        .update(cx, |pane, cx| pane.set_bot_conversation(true, cx));
                    this.editor
                        .update(cx, |input, cx| input.set_placeholder("Message", window, cx));
                    this.sync_slash(cx);
                    cx.notify();
                });
            }
        })
        .detach();
    }

    pub(crate) fn inspect(&mut self, cx: &mut Context<Self>) {
        let Some(scope) = self.scope.clone() else {
            return;
        };
        let client = self.api.client.clone();
        self.capability_error = None;
        self.capabilities = Some(run(
            cx,
            async move {
                let mut catalog: Catalog = client.get(&scope.path()).await?;
                if scope.fresh && !scope.selections.is_empty() {
                    let mut query = scope.clone();
                    query.selections.clear();
                    if let Ok(all) = client.get::<Catalog>(&query.path()).await {
                        catalog.harnesses.extend(
                            all.harnesses
                                .into_iter()
                                .filter(|c| c.harness.id != scope.harness),
                        );
                    }
                }
                Ok(catalog)
            },
            |this, result, cx| {
                this.capabilities = None;
                match result {
                    Ok(catalog) => {
                        let active = catalog
                            .harnesses
                            .iter()
                            .find(|c| c.harness.id == this.harness());
                        if let Some(cap) = active
                            && cap.inspection_failed
                        {
                            this.capability_error =
                                Some(format!("Couldn’t load models for {}.", cap.harness.name));
                        }
                        this.catalog = catalog;
                    }
                    Err(error) => this.capability_error = Some(error.to_string()),
                }
                this.rebuild_configuration(cx);
            },
        ));
    }

    pub(crate) fn harness(&self) -> &str {
        self.scope.as_ref().map_or("", |scope| &scope.harness)
    }

    fn rebuild_configuration(&mut self, cx: &mut Context<Self>) {
        let Some(detail) = &self.detail else {
            return;
        };
        let cap = self
            .catalog
            .harnesses
            .iter()
            .find(|c| c.harness.id == self.harness());
        self.configuration = Configuration::resolve(detail, cap);
        self.rebuild_commands(cx);
    }

    pub(crate) fn refresh_skills(&mut self, cx: &mut Context<Self>) {
        if self.skills_task.is_some() || self.is_bot {
            return;
        }
        let Some(detail) = &self.detail else {
            return;
        };
        let path = format!(
            "/v1/composer-skills?projectId={}&sessionId={}",
            segment(&detail.session.project_id),
            segment(&self.session_id)
        );
        let client = self.api.client.clone();
        self.skills_task = Some(run(
            cx,
            async move { client.get::<ComposerSkills>(&path).await },
            |this, result, cx| {
                this.skills_task = None;
                if let Ok(catalog) = result {
                    this.skills = catalog.skills;
                    this.rebuild_commands(cx);
                }
            },
        ));
    }

    fn rebuild_commands(&mut self, cx: &mut Context<Self>) {
        let native = self
            .detail
            .as_ref()
            .and_then(|d| d.skills.as_ref())
            .or_else(|| {
                self.catalog
                    .harnesses
                    .iter()
                    .find(|c| c.harness.id == self.harness())
                    .and_then(|c| c.skills.as_ref())
            });
        self.commands = Commands::merge(native, &self.skills);
        self.update_matches(cx);
    }

    pub(crate) fn running(&self) -> bool {
        !self.is_bot && self.question.is_none() && self.detail.as_ref().is_some_and(Detail::running)
    }

    pub(crate) fn defer_refresh(&self, window: &Window, cx: &mut Context<Self>) {
        cx.spawn_in(window, async move |weak, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(350))
                .await;
            let _ = weak.update_in(cx, |this, window, cx| this.refresh(window, cx));
        })
        .detach();
    }
}
