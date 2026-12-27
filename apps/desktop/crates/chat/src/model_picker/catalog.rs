use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use desktop_core::Client;

pub(super) const FRESHNESS: Duration = Duration::from_secs(5 * 60);

use crate::{
    Setting,
    config::{Capability, Catalog},
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Model {
    pub harness: String,
    pub field: Option<String>,
    pub value: String,
    pub name: String,
}

impl Catalog {
    pub async fn load(client: &Client, cwd: Option<&str>) -> anyhow::Result<Self> {
        client
            .get(&capability_path(cwd, None, &BTreeMap::new()))
            .await
    }

    pub fn has_models(&self) -> bool {
        self.harnesses.iter().any(Capability::offers_models)
    }

    pub fn stale(&self) -> bool {
        !self.current()
            || self
                .validated_at
                .is_none_or(|time| time.elapsed() >= FRESHNESS)
    }

    pub fn invalidate(&mut self) {
        self.validated_at = None;
    }

    pub fn refresh(&mut self, mut catalog: Self) {
        for next in &mut catalog.harnesses {
            if next.inspection_failed
                && next.config_options.is_empty()
                && next.harness.available()
                && let Some(prior) = self.capability(&next.harness.id)
                && prior.harness.same_account(&next.harness)
            {
                next.config_options.clone_from(&prior.config_options);
            }
        }
        catalog.validated_at.get_or_insert_with(Instant::now);
        *self = catalog;
    }

    pub fn find(&self, key: &(String, String)) -> Option<Model> {
        let capability = self.capability(&key.0)?;
        if !capability.offers_models() {
            return None;
        }
        match capability.model() {
            Some(setting) => Model::from_setting(&key.0, setting, &key.1),
            None if key.1.is_empty() => Some(capability.harness_default()),
            None => None,
        }
    }

    #[cfg(feature = "ui-frames")]
    pub fn frame_model(&self, harness: &str, value: &str) -> Option<Model> {
        let mut matches = self
            .harnesses
            .iter()
            .filter(|cap| cap.harness.id == harness);
        let cap = matches.next()?;
        if matches.next().is_some()
            || !self.current()
            || cap.inspection_failed
            || !cap.harness.available()
            || !cap.harness.unambiguous_account()
        {
            return None;
        }
        let mut fields = cap.config_options.iter().filter(|field| field.model());
        let field = fields.next()?;
        if fields.next().is_some()
            || cap
                .config_options
                .iter()
                .filter(|option| option.id == field.id)
                .count()
                != 1
            || field
                .options
                .iter()
                .filter(|choice| choice.value == value)
                .count()
                != 1
        {
            return None;
        }
        Model::from_setting(harness, field, value)
    }

    pub fn can_restore_on_switch(
        &self,
        carried: Option<&str>,
        preferred: &(String, String),
    ) -> bool {
        self.current()
            && !self.preferred_only()
            && !self.harnesses.iter().any(|cap| {
                Some(cap.harness.id.as_str()) == carried
                    && (cap.harness.available() || cap.inspection_failed)
            })
            && self
                .capability(&preferred.0)
                .is_some_and(|cap| !cap.inspection_failed)
            && self.find(preferred).is_some()
    }

    pub fn current_model(&self, harness: &str) -> Option<Model> {
        let cap = self.capability(harness)?;
        if !cap.offers_models() {
            return None;
        }
        match cap.model() {
            Some(field) => Model::from_setting(harness, field, &field.current_value),
            None => Some(cap.harness_default()),
        }
    }

    pub fn retains_settings(&self, expanded: &Self, model: &Model) -> bool {
        let Some(before) = self.capability(&model.harness) else {
            return false;
        };
        let Some(next) = expanded.capability(&model.harness) else {
            return false;
        };
        self.current()
            && expanded.current()
            && !next.inspection_failed
            && next.harness.same_account(&before.harness)
            && expanded.find(&model.key()).as_ref() == Some(model)
            && next.config_options == before.config_options
            && next.modes == before.modes
            && next.supports_goals == before.supports_goals
            && next.supports_steering == before.supports_steering
            && next.unapplied_config_selections == before.unapplied_config_selections
    }

    pub fn default_settings(&self, model: &Model) -> Option<&[Setting]> {
        let capability = self.capability(&model.harness)?;
        if !capability.offers_models() {
            return None;
        }
        let matches = match capability.model() {
            Some(setting) => {
                model.field.as_ref() == Some(&setting.id)
                    && setting.current_value == model.value
                    && setting.offers(&model.value)
            }
            None => model.field.is_none() && model.value.is_empty(),
        };
        matches.then_some(&capability.config_options)
    }

    pub(crate) fn capability(&self, harness: &str) -> Option<&Capability> {
        self.harnesses.iter().find(|cap| cap.harness.id == harness)
    }

    fn resolved_settings(
        self,
        model: &Model,
        account: Option<&str>,
        requested: &mut BTreeMap<String, String>,
    ) -> Option<Vec<Setting>> {
        let cap = self
            .harnesses
            .into_iter()
            .find(|c| c.harness.id == model.harness)?;
        let setting = cap.model()?;
        let applied = cap.harness.available()
            && cap.harness.matches_session(account)
            && model.field.as_ref() == Some(&setting.id)
            && !cap.unapplied_config_selections.contains_key(&setting.id)
            && setting.current_value == model.value
            && setting.offers(&model.value);
        if !applied {
            return None;
        }
        requested.retain(|id, _| !cap.unapplied_config_selections.contains_key(id));
        Some(cap.config_options)
    }
}

impl Capability {
    pub(crate) fn model(&self) -> Option<&Setting> {
        self.config_options.iter().find(|s| s.model())
    }

    pub(crate) fn offers_models(&self) -> bool {
        self.harness.available()
            && self.model().map_or(!self.inspection_failed, |s| {
                s.options.iter().any(|choice| !choice.value.is_empty())
            })
    }

    pub(crate) fn harness_default(&self) -> Model {
        Model {
            harness: self.harness.id.clone(),
            name: self.harness.name.clone(),
            field: None,
            value: String::new(),
        }
    }
}

impl Model {
    pub fn key(&self) -> (String, String) {
        (self.harness.clone(), self.value.clone())
    }

    pub fn selections(&self, parameters: &BTreeMap<String, String>) -> BTreeMap<String, String> {
        let mut values = parameters.clone();
        if let Some(field) = &self.field {
            values.insert(field.clone(), self.value.clone());
        }
        values
    }

    pub async fn resolve_settings(
        &self,
        client: &Client,
        cwd: Option<&str>,
        account: Option<&str>,
        requested: &mut BTreeMap<String, String>,
    ) -> anyhow::Result<Option<Vec<Setting>>> {
        let path = capability_path(cwd, Some(&self.harness), &self.selections(requested));
        let scoped: Catalog = client.get(&path).await?;
        Ok(scoped.resolved_settings(self, account, requested))
    }

    pub(crate) fn from_setting(harness: &str, setting: &Setting, value: &str) -> Option<Self> {
        if value.is_empty() {
            return None;
        }
        let choice = setting.options.iter().find(|item| item.value == value)?;
        Some(Self::new(harness, setting, choice))
    }

    pub(super) fn new(harness: &str, setting: &Setting, choice: &crate::Choice) -> Self {
        Self {
            harness: harness.into(),
            name: choice.name.clone(),
            field: Some(setting.id.clone()),
            value: choice.value.clone(),
        }
    }
}

pub(crate) fn capability_path(
    cwd: Option<&str>,
    harness: Option<&str>,
    selections: &BTreeMap<String, String>,
) -> String {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    if let Some(cwd) = cwd {
        query.append_pair("cwd", cwd);
    }
    if let Some(harness) = harness {
        query.append_pair("harnessId", harness);
        for (key, value) in selections {
            query.append_pair(&format!("config.{key}"), value);
        }
    }
    let query = query.finish();
    if query.is_empty() {
        "/v1/capabilities".into()
    } else {
        format!("/v1/capabilities?{query}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn disabled_and_unready_harnesses_cannot_carry_a_model_to_the_destination() {
        let catalog: Catalog = serde_json::from_value(json!({"harnesses":[
            {"harness":{"id":"studio","enabled":true}},
            {"harness":{"id":"disabled","enabled":false}},
            {"harness":{"id":"unready","enabled":true,"readiness":{"state":"missing"}}},
            {"harness":{"id":"uncertain","enabled":false},"inspectionFailed":true}
        ]}))
        .unwrap();
        let fallback = ("studio".into(), String::new());
        assert!(catalog.can_restore_on_switch(Some("disabled"), &fallback));
        assert!(catalog.can_restore_on_switch(Some("unready"), &fallback));
        assert!(!catalog.can_restore_on_switch(Some("uncertain"), &fallback));
        assert!(
            !catalog.can_restore_on_switch(Some("unready"), &("disabled".into(), String::new()))
        );
    }

    #[test]
    fn destination_defaults_only_replace_a_missing_harness_in_a_complete_catalog() {
        let mut catalog: Catalog = serde_json::from_value(json!({"harnesses":[
            {"harness":{"id":"studio","enabled":true},"configOptions":[
                {"id":"model","name":"Model","currentValue":"large","options":[{"name":"Large","value":"large"}]}]},
            {"harness":{"id":"assistant","enabled":true},"inspectionFailed":true}
        ]})).unwrap();
        let preferred = ("studio".into(), "large".into());
        assert!(catalog.can_restore_on_switch(Some("absent"), &preferred));
        assert!(catalog.can_restore_on_switch(None, &preferred));
        assert!(!catalog.can_restore_on_switch(Some("studio"), &preferred));
        assert!(!catalog.can_restore_on_switch(Some("assistant"), &preferred));
        assert!(!catalog.can_restore_on_switch(Some("absent"), &("studio".into(), "gone".into())));
        catalog.preferred_only = true;
        assert!(!catalog.can_restore_on_switch(Some("absent"), &preferred));
        catalog.preferred_only = false;
        catalog.harnesses[0].inspection_failed = true;
        assert!(!catalog.can_restore_on_switch(Some("absent"), &preferred));
        catalog.harnesses[0].inspection_failed = false;
        catalog.generation = Some(std::sync::Weak::new());
        assert!(!catalog.can_restore_on_switch(Some("absent"), &preferred));
    }

    #[test]
    fn current_model_uses_the_offered_value_on_the_matching_harness_only() {
        let catalog: Catalog = serde_json::from_value(json!({"harnesses":[
            {"harness":{"id":"codex","enabled":true},"configOptions":[
                {"id":"model","name":"Model","category":"model","currentValue":"second",
                 "options":[{"name":"First","value":"first"},{"name":"Second","value":"second"}]}]},
            {"harness":{"id":"other","enabled":true},"configOptions":[]}
        ]}))
        .unwrap();
        assert_eq!(catalog.current_model("codex").unwrap().value, "second");
        assert!(catalog.current_model("absent").is_none());
        assert!(catalog.current_model("other").unwrap().field.is_none());
        let mut changed = catalog;
        changed.harnesses[0].config_options[0].current_value = "gone".into();
        assert!(changed.current_model("codex").is_none());
    }

    #[test]
    fn scoped_settings_require_the_requested_harness_account_field_and_applied_model() {
        let response = |unapplied| -> Catalog {
            serde_json::from_value(json!({"harnesses":[
                {"harness":{"id":"agent","enabled":true,"auth":{"activeAccountId":"team"}},
                 "unappliedConfigSelections":unapplied,
                 "configOptions":[{"id":"agent.model","name":"Model","category":"model","currentValue":"picked",
                    "options":[{"name":"Picked","value":"picked"},{"name":"Other","value":"other"}]}]}
            ]})).unwrap()
        };
        let catalog = response(json!({}));
        let mut model = catalog.find(&("agent".into(), "picked".into())).unwrap();
        let mut values = BTreeMap::from([
            ("effort".into(), "max".into()),
            ("speed".into(), "fast".into()),
        ]);
        let settings =
            response(json!({"effort":"max"})).resolved_settings(&model, Some("team"), &mut values);
        assert!(settings.is_some());
        assert_eq!(values, BTreeMap::from([("speed".into(), "fast".into())]));
        assert!(
            response(json!({}))
                .resolved_settings(&model, Some("personal"), &mut values)
                .is_none()
        );
        assert!(
            response(json!({"agent.model":"picked"}))
                .resolved_settings(&model, None, &mut values)
                .is_none()
        );
        model.value = "other".into();
        assert!(catalog.default_settings(&model).is_none());
        assert!(
            response(json!({}))
                .resolved_settings(&model, None, &mut values)
                .is_none()
        );
        model.value = "picked".into();
        model.field = Some("model".into());
        assert!(
            response(json!({}))
                .resolved_settings(&model, None, &mut values)
                .is_none()
        );
        model.harness = "other".into();
        assert!(
            response(json!({}))
                .resolved_settings(&model, None, &mut values)
                .is_none()
        );
    }
}
