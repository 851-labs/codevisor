use crate::conversation::Bot;
use anyhow::{Result, ensure};
use desktop_core::{Client, segment};
use serde::{Deserialize, Deserializer};
use serde_json::json;
use std::collections::BTreeMap;
use url::form_urlencoded;

pub(crate) type Selections = BTreeMap<String, String>;

#[derive(Clone, Deserialize)]
pub(crate) struct Catalog {
    pub harnesses: Vec<Capability>,
    #[serde(skip)]
    active: usize,
}

#[derive(Clone, Deserialize)]
pub(crate) struct Capability {
    pub harness: Harness,
    #[serde(rename = "configOptions")]
    options: Vec<Field>,
}

#[derive(Clone, Deserialize)]
pub(crate) struct Harness {
    pub id: String,
    pub name: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Field {
    pub id: String,
    pub name: String,
    category: Option<String>,
    pub current_value: String,
    #[serde(deserialize_with = "choices")]
    pub options: Vec<Choice>,
}

#[derive(Clone, Deserialize)]
pub(crate) struct Choice {
    pub name: String,
    pub value: String,
}

#[derive(Clone)]
pub(crate) struct Pick {
    pub harness: String,
    pub field: String,
    pub value: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ConfigReply {
    #[serde(default)]
    config_options: Vec<Field>,
}

impl Catalog {
    pub async fn load(client: &Client, editing: Option<&Bot>) -> Result<Self> {
        let filter = editing.map(|bot| bot.harness_id.as_str());
        let selections = editing
            .map(|bot| bot.config_selections.clone())
            .unwrap_or_default();
        Self::fetch(client, filter, &selections).await
    }

    async fn fetch(
        client: &Client,
        harness: Option<&str>,
        selections: &Selections,
    ) -> Result<Self> {
        let path = capability_path(harness, selections);
        let mut catalog: Self = client.get(&path).await?;
        catalog.normalize(harness, selections);
        Ok(catalog)
    }

    fn normalize(&mut self, filter: Option<&str>, selections: &Selections) {
        self.harnesses
            .retain(|cap| filter.is_none_or(|id| id == cap.harness.id) && cap.model().is_some());
        for capability in &mut self.harnesses {
            capability.apply(selections);
        }
    }

    pub fn selected(&self) -> Option<&Capability> {
        self.harnesses.get(self.active)
    }

    /// Selecting an existing bot's configuration changes that session immediately.
    /// For new bots only model changes need a server-side capability resolution.
    pub async fn choose(
        mut self,
        pick: Pick,
        session: Option<String>,
        client: &Client,
    ) -> Result<Self> {
        let Some(index) = self
            .harnesses
            .iter()
            .position(|c| c.harness.id == pick.harness)
        else {
            anyhow::bail!("This harness is no longer available.");
        };
        let cap = &mut self.harnesses[index];
        let Some(field) = cap.options.iter_mut().find(|field| field.id == pick.field) else {
            anyhow::bail!("This option is no longer available.");
        };
        ensure!(
            field.supports(&pick.value),
            "The selected value is no longer available."
        );
        let is_model = field.is_model();
        field.current_value.clone_from(&pick.value);
        self.active = index;

        if let Some(session) = session {
            let path = format!("/v1/sessions/{}/config", segment(&session));
            let reply: ConfigReply = client
                .post(
                    &path,
                    &json!({
                        "configId": pick.field, "value": pick.value
                    }),
                )
                .await?;
            if reply.config_options.iter().any(Field::is_model) {
                cap.options = reply.config_options;
                cap.apply(&Selections::new());
                return Ok(self);
            }
        }

        if is_model {
            let selections = Selections::from([(pick.field, pick.value)]);
            // A timed-out inspection can still use the advertised catalog and the user's pick.
            if let Ok(resolved) = Self::fetch(client, Some(&pick.harness), &selections).await
                && let Some(updated) = resolved.harnesses.into_iter().next()
            {
                *cap = updated;
            }
        }
        Ok(self)
    }
}

impl Capability {
    pub fn model(&self) -> Option<&Field> {
        self.options.iter().find(|field| field.is_model())
    }

    pub fn parameters(&self) -> Vec<&Field> {
        let mut fields: Vec<_> = self
            .options
            .iter()
            .filter(|option| {
                !option.options.is_empty()
                    && !matches!(option.id.as_str(), "mode" | "model")
                    && !matches!(option.category.as_deref(), Some("model" | "mode"))
            })
            .collect();
        fields.sort_by_key(|field| (field.priority(), &field.name));
        fields
    }

    pub fn selections(&self) -> Selections {
        let mut values = Selections::new();
        for field in &self.options {
            if !field.options.is_empty() {
                values
                    .entry(field.id.clone())
                    .or_insert_with(|| field.current_value.clone());
            }
        }
        values
    }

    fn apply(&mut self, selections: &Selections) {
        for field in &mut self.options {
            if let Some(value) = selections
                .get(&field.id)
                .filter(|value| field.supports(value))
            {
                field.current_value.clone_from(value);
            } else if !field.supports(&field.current_value)
                && let Some(first) = field.options.first()
            {
                field.current_value.clone_from(&first.value);
            }
        }
    }
}

impl Field {
    fn supports(&self, value: &str) -> bool {
        self.options.iter().any(|choice| choice.value == value)
    }

    fn is_model(&self) -> bool {
        self.category.as_deref() == Some("model") && !self.options.is_empty()
    }

    fn priority(&self) -> u8 {
        match self.category.as_deref() {
            Some("thought_level") => 0,
            Some("speed") => 1,
            Some("model_config") => 2,
            _ => 3,
        }
    }

    pub fn current_name(&self) -> &str {
        self.options
            .iter()
            .find(|choice| choice.value == self.current_value)
            .map_or(&self.current_value, |choice| &choice.name)
    }
}

fn capability_path(harness: Option<&str>, selections: &Selections) -> String {
    let mut query = form_urlencoded::Serializer::new(String::new());
    // An empty cwd asks the server to use its own temporary directory.
    query.append_pair("cwd", "");
    if let Some(harness) = harness {
        query.append_pair("harnessId", harness);
    }
    for (key, value) in selections {
        query.append_pair(&format!("config.{key}"), value);
    }
    format!("/v1/capabilities?{}", query.finish())
}

fn choices<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<Choice>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Options {
        Flat(Vec<Choice>),
        Grouped(Vec<Group>),
    }
    #[derive(Deserialize)]
    struct Group {
        options: Vec<Choice>,
    }
    Ok(match Options::deserialize(deserializer)? {
        Options::Flat(items) => items,
        Options::Grouped(groups) => groups.into_iter().flat_map(|group| group.options).collect(),
    })
}

#[cfg(test)]
mod tests;
