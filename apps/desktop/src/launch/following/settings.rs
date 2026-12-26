use super::Launcher;
use crate::launch::{Catalog, ModelSelection};
use desktop_chat::{
    composer::{ComposerConfig, FollowUpSettings},
    model_picker::{Model, PickerEvent},
};
use gpui::Context;

impl Launcher {
    fn may_set_follow_ups(&self) -> bool {
        self.writing_follow_up()
            && !self.runner_destination()
            && self.routed()
            && self.draft.sandbox.is_none()
            && self.selection.ready()
            && self.catalog.current()
    }

    pub(in crate::launch) fn next_selection(&self) -> Option<&ModelSelection> {
        if !self.may_set_follow_ups() {
            return None;
        }
        if self.draft.next.settings.is_none() {
            Some(&self.selection)
        } else {
            Some(&self.following.as_ref()?.selection)
        }
    }

    pub(in crate::launch) fn clear_next_settings(&mut self, cx: &mut Context<Self>) {
        if self.readonly() && !self.writing_follow_up() {
            return;
        }
        self.draft.next.settings = None;
        self.draft.next.goal = false;
        if let Some(next) = self.following.as_mut() {
            next.selection = ModelSelection::Empty;
        }
        self.close_picker(cx);
        self.save_draft(cx);
        self.refresh_commands(cx);
    }

    pub(in crate::launch) fn configure_next(&mut self, pick: &PickerEvent, cx: &mut Context<Self>) {
        let Some(current) = self.next_selection() else {
            return;
        };
        let Some(opening) = self.selection.model() else {
            return;
        };
        let Some(mut changes) = self
            .draft
            .next
            .settings
            .clone()
            .or_else(|| FollowUpSettings::new(&self.catalog, opening).map(Box::new))
        else {
            return;
        };
        if let PickerEvent::Model(model) = pick {
            if changes.select_model(&self.catalog, opening, model) {
                self.draft.next.settings = (!changes.is_empty()).then_some(changes);
                self.save_draft(cx);
                self.restore_next_selection(cx);
            }
            return;
        }
        let ModelSelection::Ready { model, config, .. } = current else {
            return;
        };
        let mut config = config.clone();
        if changes.selected(&self.catalog, opening).as_ref() != Some(model)
            || !changes.configure(&mut config, pick)
        {
            return;
        }
        let model = model.clone();
        if matches!(config.plan(), Some((true, _))) {
            self.draft.next.goal = false;
        }
        if let Some(next) = self.following.as_mut() {
            next.selection = ModelSelection::Ready {
                model,
                config,
                scoped: None,
            };
        }
        self.draft.next.settings = (!changes.is_empty()).then_some(changes);
        self.save_draft(cx);
        self.refresh_commands(cx);
    }

    pub(in crate::launch) fn toggle_next_goal(&mut self, cx: &mut Context<Self>) {
        if !self.writing_follow_up() {
            return;
        }
        if !self.draft.next.goal {
            let Some(config) = self
                .next_selection()
                .and_then(ModelSelection::config)
                .filter(|c| c.supports_goals())
            else {
                return;
            };
            if let Some((true, exit)) = config.plan() {
                self.configure_next(&exit, cx);
                if !self
                    .next_selection()
                    .and_then(ModelSelection::config)
                    .is_some_and(|c| !matches!(c.plan(), Some((true, _))))
                {
                    return;
                }
            }
        }
        self.draft.next.goal = !self.draft.next.goal;
        self.save_draft(cx);
        self.refresh_commands(cx);
    }

    pub(super) fn restore_next_selection(&mut self, cx: &mut Context<Self>) {
        let Some(next) = self.following.as_mut() else {
            return;
        };
        next.selection = ModelSelection::Empty;
        self.refresh_commands(cx);
        if !self.may_set_follow_ups() {
            return;
        }
        let Some(settings) = self.draft.next.settings.as_ref() else {
            return;
        };
        let Some(opening) = self.selection.model() else {
            return;
        };
        let Some(model) = settings.selected(&self.catalog, opening) else {
            return;
        };
        if opening == &model || self.catalog.default_settings(&model).is_some() {
            self.accept_next_model(model, None, cx);
            return;
        }
        let client = self.client.clone();
        let cwd = self.cwd().map(str::to_owned);
        let target = model.clone();
        let expected = settings.clone();
        let connection = client.connection_id();
        let task = desktop_ui::run(
            cx,
            async move {
                client.verify_connection().await?;
                let catalog =
                    ComposerConfig::inspect(&client, cwd.as_deref(), &target, &Default::default())
                        .await?;
                Ok((target, catalog))
            },
            move |this, result, cx| {
                if this.draft.next.settings.as_ref() != Some(&expected)
                    || this.connection() != Some(connection)
                {
                    return;
                }
                if let Ok((model, scoped)) = result {
                    this.accept_next_model(model, Some(scoped), cx);
                } else if let Some(next) = this.following.as_mut() {
                    next.selection = ModelSelection::Empty;
                    this.refresh_commands(cx);
                }
            },
        );
        if let Some(next) = self.following.as_mut() {
            next.selection = ModelSelection::Resolving {
                model,
                retry: None,
                _task: task,
            };
        }
    }

    fn accept_next_model(&mut self, model: Model, scoped: Option<Catalog>, cx: &mut Context<Self>) {
        let Some(settings) = self.draft.next.settings.as_ref() else {
            return;
        };
        let Some(next) = self.following.as_mut() else {
            return;
        };
        let config = if self.selection.model() == Some(&model) {
            self.selection.config().cloned()
        } else {
            let mut fresh = ComposerConfig::resolve_draft(
                &self.catalog,
                scoped.as_ref(),
                &model,
                &mut Default::default(),
            );
            if let Some(config) = fresh.as_mut()
                && let Some(mode) = self
                    .selection
                    .config()
                    .and_then(ComposerConfig::current_mode)
            {
                config.set_mode(mode);
            }
            fresh
        };
        next.selection = match config.and_then(|config| settings.restore(config)) {
            Some(config) => ModelSelection::Ready {
                model,
                config,
                scoped,
            },
            None => ModelSelection::Empty,
        };
        self.refresh_commands(cx);
        self.refresh_picker(cx);
    }
}
