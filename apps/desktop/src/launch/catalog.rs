use desktop_chat::Setting;
use desktop_core::Client;
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Default, Deserialize)]
pub struct Catalog {
    pub harnesses: Vec<Capability>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Capability {
    pub harness: Harness,
    #[serde(default)]
    pub config_options: Vec<Setting>,
}

#[derive(Deserialize)]
pub struct Harness {
    pub id: String,
    pub name: String,
    pub enabled: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Model {
    pub harness: String,
    pub section: String,
    pub field: Option<String>,
    pub value: String,
    pub name: String,
}

impl Catalog {
    pub async fn load(client: &Client, cwd: Option<String>) -> anyhow::Result<Self> {
        let path = match cwd {
            Some(path) => format!("/v1/capabilities?cwd={}", desktop_core::segment(&path)),
            None => "/v1/capabilities".into(),
        };
        client.get(&path).await
    }

    pub fn models(&self) -> Vec<Model> {
        let mut rows = Vec::new();
        for cap in self.harnesses.iter().filter(|cap| cap.harness.enabled) {
            let harness = &cap.harness;
            if let Some(setting) = cap
                .config_options
                .iter()
                .find(|s| s.model() && !s.options.is_empty())
            {
                for option in &setting.options {
                    rows.push(Model {
                        harness: harness.id.clone(),
                        section: harness.name.clone(),
                        field: Some(setting.id.clone()),
                        name: option.name.clone(),
                        value: option.value.clone(),
                    });
                }
            } else {
                rows.push(Model {
                    harness: harness.id.clone(),
                    section: harness.name.clone(),
                    field: None,
                    value: String::new(),
                    name: harness.name.clone(),
                });
            }
        }
        rows
    }

    pub fn options(&self, harness: &str) -> impl Iterator<Item = &Setting> {
        self.harnesses
            .iter()
            .filter(move |cap| cap.harness.id == harness)
            .flat_map(|cap| cap.config_options.iter())
            .filter(|setting| !setting.model() && !setting.options.is_empty())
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
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn model_choice_preserves_harness_specific_keys_and_filters_disabled_harnesses() {
        let catalog: Catalog = serde_json::from_str(
            r#"{"harnesses":[
        {"harness":{"id":"agent","name":"Work","enabled":true},"configOptions":[
        {"id":"provider-model","name":"Model","category":"model","currentValue":"ids/selected",
        "options":[{"name":"Local","options":[{"value":"ids/selected","name":"Model Name"}]}]}]},
        {"harness":{"id":"disabled","name":"Unavailable","enabled":false}}
        ]}"#,
        )
        .unwrap();
        let models = catalog.models();
        assert_eq!(models.len(), 1);
        let model = &models[0];
        assert_eq!(model.name, "Model Name");
        assert_eq!(
            model.selections(&BTreeMap::new())["provider-model"],
            "ids/selected"
        );
    }
}
