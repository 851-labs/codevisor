use super::{Action, Detail, Runner};
use crate::{
    Setting,
    config::{Capability, Configuration, Pick},
    model_picker::PickerEvent,
};
use anyhow::{Result, ensure};
use desktop_core::{Client, ServerError};
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    config_id: String,
    #[serde(default)]
    config_options: Vec<Setting>,
}

fn valid_value(value: &str) -> bool {
    !value.trim().is_empty() && value.encode_utf16().take(513).count() <= 512
}

fn valid(id: &str, value: &str) -> bool {
    matches!(id, "model" | "effort" | "speed") && valid_value(value)
}

impl Configuration {
    pub(crate) fn offers_runner_event(&self, event: &PickerEvent) -> bool {
        match event {
            PickerEvent::Model(model) => {
                model.harness == "codex"
                    && model.field.as_deref() == Some("model")
                    && self.model().is_some_and(|field| field.offers(&model.value))
            }
            PickerEvent::Setting { id, value } => self
                .parameters()
                .any(|field| field.id == *id && field.offers(value)),
            _ => false,
        }
    }
}

impl Runner {
    pub(super) fn allows_setting(action: &Action) -> bool {
        match action {
            Action::Pick(Pick::Config { id, value }) => valid(id, value),
            Action::ChooseModel(change) => {
                !change.switch
                    && change.model.harness == "codex"
                    && change.model.field.as_deref() == Some("model")
                    && valid_value(&change.model.value)
            }
            _ => false,
        }
    }

    pub(crate) fn settings(options: &mut Vec<Setting>) {
        let mut seen = std::collections::HashSet::new();
        options.retain_mut(|setting| {
            if !matches!(setting.id.as_str(), "model" | "effort" | "speed")
                || setting.mode()
                || setting.model() != (setting.id == "model")
                || !seen.insert(setting.id.clone())
            {
                return false;
            }
            setting.options.retain(|choice| valid_value(&choice.value));
            !setting.options.is_empty()
        });
        Setting::sort(options);
    }

    pub(crate) fn configuration(detail: &Detail, capability: Option<&Capability>) -> Configuration {
        let Some(cap) = capability
            .filter(|cap| cap.harness.id == "codex" && detail.session.harness_id == "codex")
        else {
            return Configuration::default();
        };
        let mut options = cap.config_options.clone();
        Self::settings(&mut options);
        let mut unavailable = None;
        for option in &mut options {
            let saved = detail.session.config_selections.get(&option.id);
            if option.model() {
                unavailable = detail
                    .session
                    .unavailable_config_selections
                    .get(&option.id)
                    .or_else(|| cap.unapplied_config_selections.get(&option.id))
                    .or_else(|| saved.filter(|id| !option.offers(id)))
                    .filter(|id| !id.is_empty())
                    .cloned();
                if unavailable.is_some() {
                    option.current_value.clear();
                    continue;
                }
            }
            if let Some(value) = saved.filter(|value| option.offers(value)) {
                option.current_value.clone_from(value);
            }
        }
        Configuration {
            options,
            unavailable,
            ..Default::default()
        }
    }

    pub(crate) async fn configure(
        client: &Client,
        path: &str,
        id: &str,
        value: &str,
        action_id: Uuid,
    ) -> Result<Vec<Setting>> {
        ensure!(
            valid(id, value),
            "This setting isn’t available on the sandbox."
        );
        client.verify_runner().await?;
        let body = json!({"configId":id,"value":value,"clientActionId":action_id});
        let reply: Receipt = client.post(path, &body).await.map_err(setting_error)?;
        reply.options(id)
    }
}

impl Receipt {
    fn options(mut self, requested: &str) -> Result<Vec<Setting>> {
        ensure!(
            self.config_id == requested,
            "The sandbox returned a different setting."
        );
        Runner::settings(&mut self.config_options);
        Ok(self.config_options)
    }
}

fn setting_error(error: anyhow::Error) -> anyhow::Error {
    if let Some(ServerError {
        status: StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED,
        ..
    }) = error.downcast_ref()
    {
        return anyhow::anyhow!(
            "Couldn’t change this chat’s settings. Check the sandbox connection and runner version."
        );
    }
    error
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deferred_and_live_changes_both_require_the_requested_field() {
        let deferred = || serde_json::from_value::<Receipt>(json!({"configId":"effort"})).unwrap();
        assert!(deferred().options("effort").unwrap().is_empty());
        assert!(deferred().options("model").is_err());
        assert!(serde_json::from_value::<Receipt>(json!({"configOptions":[]})).is_err());
        let reply: Receipt = serde_json::from_value(json!({
            "configId":"speed",
            "configOptions":[
                {"id":"mode","name":"Mode","currentValue":"plan","options":[{"name":"Plan","value":"plan"}]},
                {"id":"speed","name":"Speed","currentValue":"fast","options":[{"name":"Fast","value":"fast"}]}
            ]
        })).unwrap();
        let options = reply.options("speed").unwrap();
        assert_eq!(options.len(), 1);
        assert_eq!(options[0].id, "speed");
    }

    #[test]
    fn older_runners_offer_an_actionable_error_without_replaying_the_write() {
        for status in [
            StatusCode::NOT_FOUND,
            StatusCode::METHOD_NOT_ALLOWED,
            StatusCode::FORBIDDEN,
        ] {
            let error = setting_error(
                ServerError {
                    status,
                    message: "rejected".into(),
                }
                .into(),
            );
            assert_eq!(
                error.to_string().contains("runner version"),
                status != StatusCode::FORBIDDEN
            );
        }
    }
}
