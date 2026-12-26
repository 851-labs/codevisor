use super::ComposerConfig;
use crate::{
    action::SessionApi,
    config::Pick,
    model_picker::{Catalog, Model, PickerEvent},
    session::Detail,
};
use anyhow::{Result, ensure};
use desktop_core::Client;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use uuid::Uuid;

mod apply;
#[cfg(test)]
mod tests;

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Change {
    from: String,
    value: String,
    action: Uuid,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FollowUpSettings {
    harness: String,
    account: Option<String>,
    field: Option<String>,
    original: String,
    model: Option<Change>,
    parameters: BTreeMap<String, Change>,
    mode: Option<Change>,
}

impl Change {
    fn replacement(prior: Option<&Self>, current: &str, next: &str) -> Option<Self> {
        let from = prior.map_or(current, |change| change.from.as_str());
        (from != next).then(|| Self {
            from: from.to_owned(),
            value: next.to_owned(),
            action: Uuid::new_v4(),
        })
    }

    fn needed(&self, current: &str) -> Result<bool> {
        ensure!(
            current == self.from || current == self.value,
            "Chat settings changed elsewhere."
        );
        Ok(current != self.value)
    }
}

impl FollowUpSettings {
    pub fn new(catalog: &Catalog, opening: &Model) -> Option<Self> {
        let harness = &catalog.capability(&opening.harness)?.harness;
        let settings = Self {
            harness: opening.harness.clone(),
            account: harness.active_id().map(str::to_owned),
            field: opening.field.clone(),
            original: opening.value.clone(),
            model: None,
            parameters: BTreeMap::new(),
            mode: None,
        };
        settings.selected(catalog, opening)?;
        Some(settings)
    }

    pub fn is_empty(&self) -> bool {
        self.model.is_none() && self.parameters.is_empty() && self.mode.is_none()
    }

    pub fn selected(&self, catalog: &Catalog, opening: &Model) -> Option<Model> {
        let capability = catalog.capability(&self.harness)?;
        let harness = &capability.harness;
        if !catalog.current()
            || !harness.available()
            || self.account.as_deref() != harness.active_id()
            || self.harness != opening.harness
            || self.field != opening.field
            || self.original != opening.value
            || self.mode.as_ref().is_some_and(|change| {
                !capability.modes.as_ref().is_some_and(|modes| {
                    modes
                        .available_modes
                        .iter()
                        .any(|mode| mode.id == change.value)
                })
            })
        {
            return None;
        }
        let value = self
            .model
            .as_ref()
            .map_or(&self.original, |change| &change.value);
        catalog
            .find(&(self.harness.clone(), value.clone()))
            .filter(|m| m.field == self.field)
    }

    pub fn select_model(&mut self, catalog: &Catalog, opening: &Model, next: &Model) -> bool {
        if self
            .selected(catalog, opening)
            .is_none_or(|m| m.value == next.value)
            || next.harness != self.harness
            || self.field.is_none()
            || next.field != self.field
            || catalog.find(&next.key()).as_ref() != Some(next)
        {
            return false;
        }
        self.model = Change::replacement(None, &self.original, &next.value);
        self.parameters.clear();
        true
    }

    pub fn configure(&mut self, config: &mut ComposerConfig, event: &PickerEvent) -> bool {
        match event {
            PickerEvent::Setting { id, value } => {
                let Some(setting) = config.setting_mut(id) else {
                    return false;
                };
                if setting.current_value == *value || !setting.offers(value) {
                    return false;
                }
                let prior = self.parameters.remove(id);
                if let Some(change) =
                    Change::replacement(prior.as_ref(), &setting.current_value, value)
                {
                    self.parameters.insert(id.clone(), change);
                }
                setting.current_value.clone_from(value);
                true
            }
            PickerEvent::Mode(value) => {
                let Some(current) = config.current_mode() else {
                    return false;
                };
                if current == value {
                    return false;
                }
                let change = Change::replacement(self.mode.as_ref(), current, value);
                if !config.set_mode(value) {
                    return false;
                }
                self.mode = change;
                true
            }
            _ => false,
        }
    }

    pub fn restore(&self, mut config: ComposerConfig) -> Option<ComposerConfig> {
        for (id, change) in &self.parameters {
            let setting = config.setting_mut(id)?;
            if !setting.offers(&change.value) {
                return None;
            }
            setting.current_value.clone_from(&change.value);
        }
        if let Some(change) = &self.mode
            && !config.set_mode(&change.value)
        {
            return None;
        }
        Some(config)
    }

    pub fn previous_effort(&self) -> Option<&str> {
        self.parameters
            .values()
            .find(|change| change.value == "persistent")
            .map(|change| change.from.as_str())
    }
}
