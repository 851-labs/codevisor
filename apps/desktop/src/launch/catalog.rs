use desktop_chat::{
    Setting,
    composer::ComposerConfig,
    model_picker::{Catalog, Model, ModelPreferences, PickerEvent},
};
use desktop_ui::run;
use gpui::{Context, Task};
use std::collections::BTreeMap;

use super::{ActiveDraft, LaunchEvent, Launcher};

mod discovery;
mod preparation;
#[cfg(test)]
mod tests;

#[derive(Default)]
pub(super) enum ModelSelection {
    #[default]
    Empty,
    Prepared {
        harness: String,
        config: ComposerConfig,
    },
    Resolving {
        model: Model,
        retry: Option<BTreeMap<String, String>>,
        _task: Task<()>,
    },
    Retry {
        key: (String, String),
        parameters: BTreeMap<String, String>,
    },
    Ready {
        model: Model,
        config: ComposerConfig,
        scoped: Option<Catalog>,
    },
}

impl ModelSelection {
    fn reset(&mut self) {
        *self = match std::mem::take(self) {
            Self::Resolving {
                model,
                retry: Some(parameters),
                ..
            } => Self::Retry {
                key: model.key(),
                parameters,
            },
            pending @ Self::Retry { .. } => pending,
            _ => Self::Empty,
        };
    }

    pub fn model(&self) -> Option<&Model> {
        match self {
            Self::Empty | Self::Prepared { .. } | Self::Retry { .. } => None,
            Self::Resolving { model, .. } | Self::Ready { model, .. } => Some(model),
        }
    }

    pub fn options(&self) -> &[Setting] {
        self.config().map_or(&[], ComposerConfig::options)
    }

    pub fn config(&self) -> Option<&ComposerConfig> {
        match self {
            Self::Prepared { config, .. } | Self::Ready { config, .. } => Some(config),
            _ => None,
        }
    }

    pub fn pending(&self) -> bool {
        matches!(self, Self::Resolving { .. })
    }

    pub fn preferred<'a>(&'a self, draft: &'a ActiveDraft) -> Option<&'a (String, String)> {
        match self {
            Self::Retry { key, .. } => Some(key),
            _ => draft.preferred.as_ref(),
        }
    }

    pub fn requested_settings(
        &self,
        draft: &ActiveDraft,
        target: &Model,
        mut remembered: BTreeMap<String, String>,
    ) -> BTreeMap<String, String> {
        let target_key = target.key();
        if let Self::Retry { key, parameters } = self
            && *key == target_key
        {
            remembered.extend(parameters.clone());
        } else if draft.preferred.as_ref() == Some(&target_key) {
            remembered.extend(draft.parameters.clone());
        } else if self.harness() == Some(&target.harness) {
            for mode in self.options().iter().filter(|option| option.mode()) {
                if let Some(value) = draft.parameters.get(&mode.id) {
                    remembered.insert(mode.id.clone(), value.clone());
                }
            }
        }
        remembered
    }
}

impl Launcher {
    pub(crate) fn inherit_model(
        &mut self,
        connection: desktop_core::ConnectionId,
        key: &(String, String),
        cx: &mut Context<Self>,
    ) {
        if self.connection() != Some(connection)
            || self.runner_destination()
            || self.configuration_locked()
            || self.attachments.staging()
            || self.menu.is_some()
            || matches!(
                self.selection,
                ModelSelection::Resolving { retry: Some(_), .. } | ModelSelection::Retry { .. }
            )
            || !self.draft.inherit_model(key, &self.editor.read(cx).value())
        {
            return;
        }
        self.loading = None;
        self.selection = ModelSelection::Empty;
        self.error = None;
        if !self.draft.target.pending()
            && !self.catalog.stale()
            && let Some(model) = self.catalog.find(key)
        {
            self.resolve_model(model, false, cx);
        } else if self.resolving.is_none() {
            self.catalog = Catalog::default();
            self.reload(cx);
        }
        self.merge_commands(cx);
    }

    pub(crate) fn harnesses_changed(&mut self, cx: &mut Context<Self>) {
        if self.sending() {
            self.catalog.invalidate();
            return;
        }
        self.loading = None;
        if let Some(picker) = self.model_picker() {
            picker.update(cx, |picker, cx| picker.finish_discovery(false, cx));
        }
        if !self.draft.identity.configuration_bound() || self.selection.pending() {
            self.selection.reset();
        }
        self.catalog = Catalog::default();
        self.reload(cx);
        self.refresh_picker(cx);
    }

    fn catalog_loaded(&mut self, catalog: Catalog, cx: &mut Context<Self>) {
        self.catalog.refresh(catalog);
        self.resolve_machine_default(cx);
        self.promote_if_ready(cx);
        let preferred = self.selection.preferred(&self.draft);
        let retry = matches!(self.selection, ModelSelection::Retry { .. });
        let model = preferred
            .and_then(|key| self.catalog.find(key))
            .or_else(|| {
                if self.client.is_runner() && !self.draft.identity.runner_staged() && !retry {
                    self.catalog.current_model("codex")
                } else {
                    None
                }
            });
        if let Some(model) = model {
            self.resolve_model(model, retry, cx);
        } else {
            self.error = if self.client.is_runner() && !self.catalog.has_models() {
                Some(
                    "Codex isn’t ready on this sandbox. Check the sandbox sign-in and retry."
                        .into(),
                )
            } else {
                preferred.map(|(_, value)| unavailable(value))
            };
            if !retry {
                self.selection =
                    ModelSelection::prepare(&self.catalog, &self.draft, self.runner_destination());
            }
        }
        self.refresh_picker(cx);
    }

    pub(super) fn resolve_model(&mut self, model: Model, explicit: bool, cx: &mut Context<Self>) {
        self.loading = None;
        self.error = None;
        let remembered = ModelPreferences::settings(&model, cx);
        let values = self
            .selection
            .requested_settings(&self.draft, &model, remembered);
        if self.catalog.default_settings(&model).is_some() {
            self.accept_model(model, None, values, explicit, cx);
            return;
        }
        let client = self.client.clone();
        let cwd = self.cwd().map(str::to_owned);
        let target = model.clone();
        let retry = explicit.then(|| values.clone());
        let task = run(
            cx,
            async move {
                let scoped =
                    ComposerConfig::inspect(&client, cwd.as_deref(), &target, &values).await?;
                Ok((target, scoped, values))
            },
            move |this, result, cx| {
                this.selection.reset();
                match result {
                    Ok((target, scoped, values)) => {
                        this.accept_model(target, Some(scoped), values, explicit, cx);
                    }
                    Err(e) => this.error = Some(format!("Couldn’t load model settings. {e}")),
                }
                this.merge_commands(cx);
                this.refresh_picker(cx);
            },
        );
        self.selection = ModelSelection::Resolving {
            model,
            retry,
            _task: task,
        };
        cx.notify();
    }

    fn accept_model(
        &mut self,
        model: Model,
        scoped: Option<Catalog>,
        mut values: BTreeMap<String, String>,
        explicit: bool,
        cx: &mut Context<Self>,
    ) {
        let Some(mut config) =
            ComposerConfig::resolve_draft(&self.catalog, scoped.as_ref(), &model, &mut values)
        else {
            if explicit {
                self.selection = ModelSelection::Retry {
                    key: model.key(),
                    parameters: values,
                };
            } else {
                self.selection = ModelSelection::Empty;
            }
            self.error = Some(
                if scoped
                    .as_ref()
                    .is_some_and(|scope| scope.find(&model.key()).is_some())
                {
                    format!(
                        "Couldn’t verify settings for {}. Refresh models or choose another model.",
                        model.name
                    )
                } else {
                    unavailable(&model.name)
                },
            );
            self.merge_commands(cx);
            return;
        };
        if explicit {
            self.draft.keep_model();
            ModelPreferences::remember_model(&model, cx);
            cx.emit(LaunchEvent::Preferred(
                self.client.connection_id(),
                model.key(),
            ));
        }
        let key = model.key();
        let same_harness = self.draft.harness() == Some(&key.0);
        if self.draft.identity.configuration_bound() {
            if let Some(mode) = &self.draft.mode {
                config.set_mode(mode);
            }
            self.selection = ModelSelection::Ready {
                model,
                config,
                scoped,
            };
            self.merge_commands(cx);
            return;
        }
        let runner = self.runner_destination();
        if !runner
            && (!same_harness
                || self
                    .draft
                    .mode
                    .as_deref()
                    .is_some_and(|mode| !config.set_mode(mode)))
        {
            self.draft.mode = None;
        }
        self.draft.prepared_harness = None;
        self.draft.preferred = Some(key);
        self.promote_if_ready(cx);
        self.draft.parameters = values;
        self.selection = ModelSelection::Ready {
            model,
            config,
            scoped,
        };
        if !runner
            && self.draft.goal
            && let Some((true, exit)) = self.plan()
        {
            self.configure(&exit, cx);
        }
        self.merge_commands(cx);
        if explicit || self.draft.initial.is_none() {
            self.save_draft(cx);
        }
        cx.notify();
    }

    pub(super) fn plan(&self) -> Option<(bool, PickerEvent)> {
        self.selection.config()?.plan()
    }

    pub(super) fn configure(&mut self, pick: &PickerEvent, cx: &mut Context<Self>) {
        if self.configuration_locked() {
            return;
        }
        let runner = self.runner_destination();
        let (model, config) = match &mut self.selection {
            ModelSelection::Ready { model, config, .. } => (Some(&*model), config),
            ModelSelection::Prepared { config, .. } if !runner => (None, config),
            _ => return,
        };
        match pick {
            PickerEvent::Setting { id, value } => {
                let Some(setting) = config.setting_mut(id) else {
                    return;
                };
                if (runner && setting.mode())
                    || setting.current_value == *value
                    || !setting.offers(value)
                {
                    return;
                }
                if setting.category == "thought_level" && value == "persistent" {
                    self.draft.remember_effort(&setting.current_value);
                }
                setting.current_value.clone_from(value);
                self.draft.parameters.insert(id.clone(), value.clone());
                self.draft.keep_model();
                if let Some(model) = model
                    && !self.client.is_worktree_preview()
                    && ModelPreferences::remember_setting(model, setting, cx)
                {
                    cx.emit(LaunchEvent::Preferred(
                        self.client.connection_id(),
                        model.key(),
                    ));
                }
            }
            PickerEvent::Mode(id) if !runner && config.set_mode(id) => {
                self.draft.mode = Some(id.clone())
            }
            _ => return,
        }
        self.selection.remember_prepared(&mut self.draft);
        if !runner && matches!(self.plan(), Some((true, _))) {
            self.draft.goal = false;
        }
        self.save_draft(cx);
        self.refresh_commands(cx);
    }
}

fn unavailable(model: &str) -> String {
    let title = if model.is_empty() {
        "This harness"
    } else {
        model
    };
    format!("{title} is no longer available. Select another model.")
}
