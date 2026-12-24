use std::collections::BTreeMap;

use anyhow::Result;
use serde_json::{Value, json};

use crate::{Setting, action::SessionApi, model_picker::Model};

pub(crate) struct ModelChange {
    pub model: Model,
    pub switch: bool,
    pub account: Option<String>,
    pub cwd: String,
    pub remembered: BTreeMap<String, String>,
    pub saved: BTreeMap<String, String>,
}

pub(crate) struct AppliedModel {
    pub model: Model,
    pub options: Vec<Setting>,
}

impl ModelChange {
    pub async fn apply(mut self, api: &SessionApi) -> Result<AppliedModel> {
        if self.switch {
            api.client
                .patch::<Value>(&api.path, &json!({"harnessId":self.model.harness}))
                .await?;
            self.saved.clear();
        }
        let Some(field) = self.model.field.as_deref() else {
            return Ok(AppliedModel {
                model: self.model,
                options: Vec::new(),
            });
        };
        let mut options = api.configure(field, &self.model.value).await?;
        if let Some(reported) = options.iter().find(|setting| setting.id == field)
            && reported.current_value != self.model.value
        {
            self.model.name = reported.title().to_owned();
            self.model.value.clone_from(&reported.current_value);
            self.remembered.clear();
        }
        self.restore_parameters(api, &mut options).await?;
        Ok(AppliedModel {
            model: self.model,
            options,
        })
    }

    async fn restore_parameters(&self, api: &SessionApi, options: &mut Vec<Setting>) -> Result<()> {
        let mut defaults = if self.needs_defaults(options) {
            self.model
                .resolve_settings(
                    &api.client,
                    Some(&self.cwd),
                    self.account.as_deref(),
                    &mut BTreeMap::new(),
                )
                .await
                .ok()
                .flatten()
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        if api.client.is_runner() {
            crate::session::Runner::settings(&mut defaults);
        }
        let deferred = options.is_empty();
        if deferred {
            options.clone_from(&defaults);
        }
        Setting::sort(options);
        let changes = self.parameter_changes(options, &defaults, deferred);
        for (id, value) in changes {
            if !options
                .iter()
                .any(|s| s.id == id && s.model_setting() && s.offers(&value))
            {
                continue;
            }
            let updated = api.configure(&id, &value).await?;
            if !updated.is_empty() {
                *options = updated;
            } else if let Some(option) = options.iter_mut().find(|s| s.id == id) {
                option.current_value = value;
            }
        }
        Ok(())
    }

    fn needs_defaults(&self, options: &[Setting]) -> bool {
        options.is_empty()
            || options.iter().filter(|s| s.model_setting()).any(|option| {
                self.remembered
                    .get(&option.id)
                    .is_none_or(|value| !option.offers(value))
            })
    }

    fn parameter_changes(
        &self,
        options: &[Setting],
        defaults: &[Setting],
        deferred: bool,
    ) -> Vec<(String, String)> {
        let mut changes = Vec::new();
        for option in options.iter().filter(|s| s.model_setting()) {
            let current = if deferred {
                self.saved.get(&option.id).unwrap_or(&option.current_value)
            } else {
                &option.current_value
            };
            let target = self
                .remembered
                .get(&option.id)
                .filter(|v| option.offers(v))
                .or_else(|| {
                    defaults
                        .iter()
                        .find(|s| s.id == option.id && s.model_setting())
                        .map(|s| &s.current_value)
                        .filter(|v| option.offers(v))
                });
            if let Some(value) = target.filter(|v| *v != current) {
                changes.push((option.id.clone(), value.clone()));
            }
        }
        changes
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn change() -> ModelChange {
        ModelChange {
            model: Model {
                harness: "studio".into(),
                field: Some("model".into()),
                value: "target".into(),
                name: "Target".into(),
            },
            switch: false,
            account: None,
            cwd: String::new(),
            remembered: BTreeMap::from([
                ("effort".into(), "high".into()),
                ("speed".into(), "removed".into()),
                ("mode".into(), "plan".into()),
                ("other".into(), "override".into()),
            ]),
            saved: BTreeMap::from([("speed".into(), "fast".into())]),
        }
    }

    fn options() -> Vec<Setting> {
        serde_json::from_value(json!([
            {"id":"effort","name":"Reasoning","category":"thought_level","currentValue":"low",
             "options":[{"name":"High","value":"high"},{"name":"Low","value":"low"}]},
            {"id":"speed","name":"Speed","currentValue":"standard",
             "options":[{"name":"Fast","value":"fast"},{"name":"Standard","value":"standard"}]},
            {"id":"mode","name":"Mode","currentValue":"build","options":[{"name":"Plan","value":"plan"}]},
            {"id":"other","name":"Other","currentValue":"original","options":[{"name":"Override","value":"override"}]}
        ])).unwrap()
    }

    #[test]
    fn an_active_model_restores_supported_preferences_then_defaults_and_skips_unchanged_values() {
        let mut change = change();
        let mut live = options();
        live[1].current_value = "fast".into();
        assert!(change.needs_defaults(&live));
        assert_eq!(
            change.parameter_changes(&live, &options(), false),
            [
                ("effort".into(), "high".into()),
                ("speed".into(), "standard".into())
            ]
        );
        change.remembered.insert("speed".into(), "fast".into());
        assert!(!change.needs_defaults(&live));
        live[0].current_value = "high".into();
        assert!(change.parameter_changes(&live, &[], false).is_empty());
    }

    #[test]
    fn a_deferred_model_validates_against_scoped_options_and_replaces_old_session_overrides() {
        let change = change();
        assert!(change.needs_defaults(&[]));
        assert!(change.parameter_changes(&[], &[], true).is_empty());
        let mut scoped = options();
        scoped[0].options.remove(0);
        assert_eq!(
            change.parameter_changes(&scoped, &scoped, true),
            [("speed".into(), "standard".into())]
        );
    }
}
