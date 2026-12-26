use super::{BTreeMap, Catalog, ComposerConfig, Model, Setting};
use crate::{
    config::{Capability, Configuration},
    model_picker::apply_selections,
};

impl ComposerConfig {
    pub fn before_model(
        catalog: &Catalog,
        harness: &str,
        parameters: &BTreeMap<String, String>,
    ) -> Option<Self> {
        let cap = catalog.capability(harness)?;
        if !catalog.current() || !cap.offers_models() || cap.inspection_failed {
            return None;
        }
        let options = cap
            .config_options
            .iter()
            .filter(|option| option.mode() && !option.model())
            .cloned()
            .map(|mut option| {
                if let Some(value) = parameters.get(&option.id)
                    && option.offers(value)
                    && !cap.unapplied_config_selections.contains_key(&option.id)
                {
                    option.current_value.clone_from(value);
                }
                option
            })
            .collect();
        Some(Self::from_capability(cap, options))
    }

    pub fn resolve(
        catalog: &Catalog,
        model: &Model,
        parameters: &mut BTreeMap<String, String>,
    ) -> Option<Self> {
        let cap = catalog.capability(&model.harness)?;
        if model
            .field
            .as_ref()
            .is_some_and(|id| cap.unapplied_config_selections.contains_key(id))
        {
            return None;
        }
        let mut options = catalog.default_settings(model)?.to_vec();
        parameters.retain(|id, _| !cap.unapplied_config_selections.contains_key(id));
        apply_selections(&mut options, parameters);
        Some(Self::from_capability(cap, options))
    }

    fn from_capability(cap: &Capability, options: Vec<Setting>) -> Self {
        Self {
            configuration: Configuration {
                options,
                goals: cap.supports_goals,
                modes: cap.modes.clone(),
                ..Default::default()
            },
            model_only: false,
        }
    }

    pub fn resolve_draft(
        catalog: &Catalog,
        inspected: Option<&Catalog>,
        model: &Model,
        parameters: &mut BTreeMap<String, String>,
    ) -> Option<Self> {
        if !catalog.current() {
            return None;
        }
        let Some(inspected) = inspected else {
            return Self::resolve(catalog, model, parameters);
        };
        let original = catalog.capability(&model.harness)?;
        let response = inspected.capability(&model.harness)?;
        if !inspected.current() || !original.harness.same_account(&response.harness) {
            return None;
        }
        if let Some(config) = Self::resolve(inspected, model, parameters) {
            return Some(config);
        }
        if model.harness != "opencode"
            || model.field.as_deref() != Some("model")
            || !parameters.is_empty()
        {
            return None;
        }
        let offered = advertised_model(catalog, model)?;
        let repeated = advertised_model(inspected, model)?;
        if offered.current_value != repeated.current_value {
            return None;
        }
        let mut selected = repeated.clone();
        selected.current_value.clone_from(&model.value);
        let mut draft = Self::from_capability(response, vec![selected]);
        draft.model_only = true;
        Some(draft)
    }
}

fn advertised_model<'a>(catalog: &'a Catalog, model: &Model) -> Option<&'a Setting> {
    let mut matches = catalog
        .harnesses
        .iter()
        .filter(|c| c.harness.id == model.harness);
    let capability = matches.next()?;
    if matches.next().is_some()
        || !capability.harness.available()
        || capability.inspection_failed
        || !capability.unapplied_config_selections.is_empty()
    {
        return None;
    }
    let mut fields = capability
        .config_options
        .iter()
        .filter(|option| option.model());
    let setting = fields.next()?;
    (setting.id == "model"
        && fields.next().is_none()
        && !setting.current_value.is_empty()
        && !model.value.is_empty()
        && setting.current_value != model.value
        && unique_choice(setting, &setting.current_value)
        && unique_choice(setting, &model.value))
    .then_some(setting)
}

fn unique_choice(setting: &Setting, value: &str) -> bool {
    setting
        .options
        .iter()
        .filter(|choice| choice.value == value)
        .count()
        == 1
}

#[cfg(test)]
mod tests;
