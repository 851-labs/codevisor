mod recovery;
pub(crate) use recovery::Recovery;
mod refresh;
pub(crate) use refresh::Refresh;
use std::time::Duration;

use desktop_transcript::{SessionSummaryUpdate, TranscriptPane};
use desktop_ui::run;
use gpui::{Context, Entity};

use crate::{
    ChatPane,
    config::{Catalog, Configuration, Scope},
    session::Detail,
    slash::{Commands, ComposerSkills},
};

impl ChatPane {
    pub fn sync_runner_settings(
        &mut self,
        session: &desktop_core::navigation::Session,
        cx: &mut Context<Self>,
    ) {
        if let Some(device) = self.api.client.runner_device()
            && session.server_id.as_deref() == Some(device)
            && session.id == self.session_id
            && self.busy != Some(crate::submission::Busy::Configure)
            && self.detail.as_ref().is_none_or(|current| {
                session.config_selections.as_deref().map_or_else(
                    || !current.session.config_selections.is_empty(),
                    |saved| saved != &current.session.config_selections,
                )
            })
        {
            self.refresh(cx);
        }
    }

    pub(super) fn session_summary(
        &mut self,
        source: Entity<TranscriptPane>,
        update: &SessionSummaryUpdate,
        cx: &mut Context<Self>,
    ) {
        if source == self.transcript
            && self.bot == crate::BotState::Ordinary
            && self.session_id == self.api.session
            && self.refresh_task.is_none()
            && self.reload.is_none()
            && self.load_error.is_none()
            && self.busy.is_none()
            && self.question.is_none()
            && source.read(cx).pending_question().is_none()
            && let Some(detail) = &mut self.detail
            && self
                .outbox
                .read(cx)
                .accept_rename(&self.api, detail, update)
        {
            return;
        }
        self.refresh(cx);
    }

    pub(super) fn update_history(&mut self, cx: &gpui::App) {
        let Some(detail) = &self.detail else { return };
        let turn = self.outbox.read(cx).turn_prompt(&self.api);
        if self.history.update(detail, turn) {
            self.recall_task = None;
        }
    }

    fn apply_detail(&mut self, mut detail: Detail, through: Option<u64>, cx: &mut Context<Self>) {
        if detail.runner
            && self.detail.as_ref().is_some_and(|prior| {
                detail.event_cursor < prior.event_cursor
                    || self.outbox.read(cx).reads.reset_since(prior.read)
            })
        {
            self.recall_task = None;
            self.history = Default::default();
            self.retried = None;
        }
        let scope = Scope::new(&detail);
        let first = self.detail.is_none();
        let replaced = !detail.runner
            && self.detail.as_ref().is_some_and(|prior| {
                let old = &prior.session;
                let new = &detail.session;
                old.agent_session_id != new.agent_session_id
                    || old.created_at != new.created_at
                    || old.project_id != new.project_id
                    || old.is_archived != new.is_archived
            });
        if self
            .detail
            .as_ref()
            .and_then(|d| d.goal.as_ref())
            .map(|g| &g.objective)
            != detail.goal.as_ref().map(|g| &g.objective)
        {
            self.confirming_clear = false;
        }
        self.transcript.update(cx, |pane, cx| {
            pane.set_plugin_machine(&detail.session.server_id, cx);
            pane.set_harness_id(Some(detail.session.harness_id.clone()), cx);
            pane.sync_question(detail.event_cursor, detail.approvals(), cx);
        });
        self.outbox.update(cx, |outbox, cx| match through {
            Some(cursor) => outbox.reconcile_live(&mut detail, cursor, cx),
            None => outbox.reconcile(&detail, cx),
        });
        self.detail = Some(detail);
        self.update_history(cx);
        if first && self.menu.kind == Some(crate::menu::Kind::Slash) {
            self.refresh_skills(cx);
        }
        let changed = replaced || self.scope.as_ref() != Some(&scope);
        if changed {
            if replaced
                || self
                    .scope
                    .as_ref()
                    .is_some_and(|previous| !previous.same_context(&scope))
            {
                self.catalog = Catalog::default();
            }
            self.scope = Some(scope);
            self.model_recovery = Recovery::default();
            self.load_capabilities(cx);
        }
        self.rebuild_configuration(changed, cx);
    }

    pub(crate) fn inspect(&mut self, cx: &mut Context<Self>) {
        self.model_recovery = Recovery::default();
        if let Some(scope) = self.scope.as_ref().filter(|s| s.fresh) {
            Catalog::forget_directory(&self.api.client, Some(&scope.cwd), cx);
        }
        self.load_capabilities(cx);
    }

    pub fn harnesses_changed(&mut self, cx: &mut Context<Self>) {
        self.capabilities = None;
        self.model_recovery = Recovery::default();
        self.catalog = Catalog::default();
        self.capability_error = None;
        if self.previews.hidden_since.is_none() {
            self.load_capabilities(cx);
        }
        self.rebuild_configuration(true, cx);
        cx.notify();
    }

    pub(crate) fn load_capabilities(&mut self, cx: &mut Context<Self>) {
        if self.api.client.is_worktree_preview() && self.bot != crate::BotState::Ordinary {
            return;
        }
        let Some(scope) = self.scope.clone() else {
            return;
        };
        let client = self.api.client.clone();
        let shared = Catalog::for_chat(&client, &scope, cx);
        let generation = Catalog::generation(&client, cx);
        let current = scope.clone();
        let verify = self.model_recovery.start();
        if !verify {
            self.capability_error = None;
        }
        self.capabilities = Some(run(
            cx,
            async move {
                if verify {
                    client.verify_connection().await?;
                }
                if scope.selections.is_empty()
                    && let Some(query) = shared
                {
                    return query.await;
                }
                let mut catalog: Catalog = client.get(&scope.path()).await?;
                catalog.generation = generation;
                if client.is_runner() {
                    anyhow::ensure!(
                        catalog
                            .capability("codex")
                            .is_some_and(|cap| cap.harness.available()),
                        "Couldn’t load Codex settings from this sandbox."
                    );
                }
                if let Some(query) = shared
                    && let Ok(all) = query.await
                {
                    catalog.include_other_harnesses(all, &scope.harness);
                }
                Ok(catalog)
            },
            move |this, result, cx| {
                this.capabilities = None;
                if this.scope.as_ref() != Some(&current) || !this.outbox.read(cx).active() {
                    return;
                }
                let delay = match result {
                    Ok(catalog) if !catalog.current() => {
                        this.catalog.invalidate();
                        this.model_recovery = Recovery::default();
                        return;
                    }
                    Ok(catalog) => this.accept_models(&current, catalog, cx),
                    Err(error) => {
                        this.capability_error = Some(error.to_string());
                        this.model_recovery.complete(Some(&error))
                    }
                };
                this.rebuild_configuration(true, cx);
                if let Some(delay) = delay {
                    this.retry_read(recovery::Read::Models, delay, cx);
                }
            },
        ));
    }

    fn accept_models(
        &mut self,
        scope: &Scope,
        mut catalog: Catalog,
        cx: &mut Context<Self>,
    ) -> Option<Duration> {
        let restored = self.bot == crate::BotState::Ordinary
            && self
                .detail
                .as_ref()
                .is_some_and(|detail| catalog.recover_chat_controls(&self.api.client, detail, cx));
        let failed = catalog
            .capability(&scope.harness)
            .filter(|cap| cap.inspection_failed);
        self.capability_error = failed.map(|cap| {
            let name = &cap.harness.name;
            if restored {
                format!("Couldn’t refresh models for {name}. Using previous chat controls.")
            } else {
                format!("Couldn’t load models for {name}.")
            }
        });
        let retry = !self.api.client.is_runner()
            && failed.is_some_and(|cap| {
                cap.harness.available()
                    && scope
                        .account
                        .as_deref()
                        .is_none_or(|id| Some(id) == cap.harness.active_id())
            });
        self.catalog.refresh(catalog);
        if retry {
            self.model_recovery.inspection_failed()
        } else {
            self.model_recovery.complete(None)
        }
    }

    pub(crate) fn harness(&self) -> &str {
        self.scope.as_ref().map_or("", |scope| &scope.harness)
    }

    fn rebuild_configuration(&mut self, catalog_changed: bool, cx: &mut Context<Self>) {
        let Some(detail) = &self.detail else {
            return;
        };
        let config = Configuration::resolve(detail, self.catalog.capability(self.harness()));
        let refresh_picker = self.menu.picker.is_some()
            && (catalog_changed
                || config.options != self.configuration.options
                || config.modes != self.configuration.modes);
        self.configuration = config;
        self.configuration.is_side_chat = self.is_side_chat;
        if refresh_picker {
            self.refresh_model_picker(cx);
        }
        self.rebuild_commands(cx);
    }

    pub(crate) fn refresh_skills(&mut self, cx: &mut Context<Self>) {
        if self.api.client.is_runner()
            || self.skills_task.is_some()
            || self.bot != crate::BotState::Ordinary
        {
            return;
        }
        let Some(detail) = &self.detail else {
            return;
        };
        let project = detail.session.project_id.clone();
        let session = self.session_id.clone();
        let client = self.api.client.clone();
        self.skills_task = Some(run(
            cx,
            async move { ComposerSkills::load(&client, Some(&project), Some(&session)).await },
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
        self.bot == crate::BotState::Ordinary
            && self.question.is_none()
            && self.detail.as_ref().is_some_and(Detail::running)
    }

    pub(crate) fn defer_refresh(&self, cx: &mut Context<Self>) {
        cx.spawn(async move |weak, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(350))
                .await;
            let _ = weak.update(cx, |this, cx| this.refresh(cx));
        })
        .detach();
    }
}
