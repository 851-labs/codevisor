use std::time::Duration;

use desktop_core::segment;
use desktop_transcript::{SessionSummaryUpdate, TranscriptPane};
use desktop_ui::{run, run_in};
use gpui::{Context, Entity, Window};

use crate::{
    ChatPane,
    config::{Catalog, Configuration, Scope},
    session::Detail,
    slash::{Commands, ComposerSkills},
};

impl ChatPane {
    pub(super) fn session_summary(
        &mut self,
        source: &Entity<TranscriptPane>,
        update: &SessionSummaryUpdate,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        if source == &self.transcript
            && self.bot == crate::BotState::Ordinary
            && self.session_id == self.api.session
            && self.refresh_task.is_none()
            && !self.reload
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
        self.refresh(window, cx);
    }

    pub(crate) fn refresh(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(detail) = &mut self.detail {
            detail.invalidate_summary();
        }
        if self.refresh_task.is_some() {
            self.reload = true;
            return;
        }
        let api = self.api.clone();
        let connection = api.client.connection_id();
        let read = self.outbox.read(cx).reads.begin();
        self.refresh_task = Some(run_in(
            window,
            cx,
            async move { api.detail(read).await },
            move |this, result, window, cx| {
                if read.is_some() && this.connection_id() != connection {
                    return;
                }
                this.refresh_task = None;
                if read.is_some() {
                    let outbox = this.outbox.read(cx);
                    if !outbox.active() {
                        return;
                    }
                    let cursor = result.as_ref().ok().map(|detail| detail.event_cursor);
                    if !outbox.reads.accepts(read, cursor) {
                        this.reload = false;
                        this.refresh(window, cx);
                        return;
                    }
                }
                match result {
                    Ok(detail) if detail.belongs_to(&this.session_id) => {
                        this.load_error = None;
                        let runner = detail.runner && read.is_some();
                        let rollback = this
                            .detail
                            .as_ref()
                            .is_some_and(|prior| detail.event_cursor < prior.event_cursor);
                        if runner || !rollback {
                            this.apply_detail(detail, cx);
                        }
                    }
                    Ok(_) => this.load_error = Some("Session does not belong to this chat.".into()),
                    Err(err) => this.load_error = Some(err.to_string()),
                }
                if this.api.client.is_runner() && this.load_error.is_some() {
                    this.scope = None;
                }
                if std::mem::take(&mut this.reload) {
                    this.refresh(window, cx);
                }
            },
        ));
    }

    fn apply_detail(&mut self, detail: Detail, cx: &mut Context<Self>) {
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
            pane.set_plugin_machine(&detail.session.server_id, cx);
            pane.set_harness_id(Some(detail.session.harness_id.clone()), cx);
            pane.sync_question(detail.event_cursor, detail.approvals(), cx);
        });
        self.outbox
            .update(cx, |outbox, cx| outbox.reconcile(&detail, cx));
        self.detail = Some(detail);
        if first && self.menu.kind == Some(crate::menu::Kind::Slash) {
            self.refresh_skills(cx);
        }
        let changed = self.scope.as_ref() != Some(&scope);
        if changed {
            if self
                .scope
                .as_ref()
                .is_some_and(|previous| !previous.same_context(&scope))
            {
                self.catalog = Catalog::default();
            }
            self.scope = Some(scope);
            self.inspect(cx);
        }
        self.rebuild_configuration(changed, cx);
    }

    pub(crate) fn inspect(&mut self, cx: &mut Context<Self>) {
        if self.api.client.is_runner() {
            return;
        }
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
                        this.catalog.refresh(catalog);
                    }
                    Err(error) => this.capability_error = Some(error.to_string()),
                }
                this.rebuild_configuration(true, cx);
            },
        ));
    }

    pub(crate) fn harness(&self) -> &str {
        self.scope.as_ref().map_or("", |scope| &scope.harness)
    }

    fn rebuild_configuration(&mut self, catalog_changed: bool, cx: &mut Context<Self>) {
        let Some(detail) = &self.detail else {
            return;
        };
        let config = if detail.runner {
            Configuration::default()
        } else {
            Configuration::resolve(detail, self.catalog.capability(self.harness()))
        };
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
        self.bot == crate::BotState::Ordinary
            && self.question.is_none()
            && self.detail.as_ref().is_some_and(Detail::running)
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
