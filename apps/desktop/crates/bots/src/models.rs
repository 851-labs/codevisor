mod session;

use crate::{conversation::Bot, editor::Route};
use anyhow::{Result, ensure};
use desktop_core::{Client, segment};
use serde::{Deserialize, Deserializer};
use serde_json::json;
use std::collections::BTreeMap;
use url::form_urlencoded;

pub(crate) type Selections = BTreeMap<String, String>;

#[derive(Clone)]
pub(crate) struct Draft {
    preferred: (String, String),
    parameters: Selections,
}

impl From<(String, String)> for Draft {
    fn from(preferred: (String, String)) -> Self {
        Self {
            preferred,
            parameters: Selections::new(),
        }
    }
}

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
    #[serde(default, rename = "unappliedConfigSelections")]
    unapplied: Selections,
}

#[derive(Clone, Deserialize)]
pub(crate) struct Harness {
    pub id: String,
    pub name: String,
    enabled: Option<bool>,
    readiness: Option<Readiness>,
}

#[derive(Clone, Deserialize)]
struct Readiness {
    state: String,
}

impl Harness {
    fn available(&self) -> bool {
        !self.id.trim().is_empty()
            && self.enabled != Some(false)
            && self
                .readiness
                .as_ref()
                .is_none_or(|status| status.state == "ready")
    }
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
    config_id: String,
    config_options: Vec<Field>,
}

impl Catalog {
    pub async fn load(route: &Route, editing: Option<&Bot>, draft: Option<Draft>) -> Result<Self> {
        let client = route.verified().await?;
        if let Some(bot) = editing {
            return Self::for_session(client, bot).await;
        }
        let mut catalog = Self::fetch(client, None, &Selections::new()).await?;
        let default = catalog.seed(draft.as_ref().map(|d| d.preferred.clone()));
        if let Some(active) = catalog.harnesses.get_mut(catalog.active) {
            if active.resolve(client).await.is_err()
                && let Some(value) = default
                && let Some(model) = active.options.iter_mut().find(|f| f.is_model())
            {
                model.current_value = value;
            }
            if let Some(draft) = draft {
                active.restore(draft);
            }
        }
        Ok(catalog)
    }

    fn seed(&mut self, preferred: Option<(String, String)>) -> Option<String> {
        let (harness, value) = preferred?;
        self.active = self
            .harnesses
            .iter()
            .position(|cap| cap.harness.id == harness)?;
        let model = self.harnesses[self.active]
            .options
            .iter_mut()
            .find(|field| field.is_model())?;
        if !model.supports(&value) {
            return None;
        }
        Some(std::mem::replace(&mut model.current_value, value))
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
        self.harnesses.retain(|cap| {
            cap.harness.available()
                && filter.is_none_or(|id| id == cap.harness.id)
                && cap.model().is_some()
        });
        for capability in &mut self.harnesses {
            capability.apply(selections);
        }
    }

    pub fn selected(&self) -> Option<&Capability> {
        self.harnesses.get(self.active)
    }

    pub fn choose(&mut self, pick: Pick, session: Option<String>) -> Result<Option<Pending>> {
        let Some(index) = self
            .harnesses
            .iter()
            .position(|c| c.harness.id == pick.harness)
        else {
            anyhow::bail!("This harness is no longer available.");
        };
        let capability = &mut self.harnesses[index];
        let Some(slot) = capability
            .options
            .iter()
            .position(|field| field.id == pick.field)
        else {
            anyhow::bail!("This option is no longer available.");
        };
        let field = &mut capability.options[slot];
        ensure!(
            field.supports(&pick.value),
            "The selected value is no longer available."
        );
        ensure!(
            index == self.active || session.is_none() && field.is_model(),
            "Choose a model for this harness first."
        );
        if index == self.active && field.current_value == pick.value {
            return Ok(None);
        }
        if session.is_none() && !field.is_model() {
            field.current_value = pick.value;
            return Ok(None);
        }
        let mut capability = capability.clone();
        capability.options[slot].current_value = pick.value;
        Ok(Some(Pending {
            capability,
            slot,
            session,
        }))
    }

    pub fn accept(&mut self, capability: Capability) {
        if let Some(index) = self
            .harnesses
            .iter()
            .position(|c| c.harness.id == capability.harness.id)
        {
            self.harnesses[index] = capability;
            self.active = index;
        }
    }
}

pub(crate) struct Pending {
    capability: Capability,
    slot: usize,
    session: Option<String>,
}

impl Pending {
    pub fn model_name(&self) -> Option<&str> {
        let field = &self.capability.options[self.slot];
        field.is_model().then(|| field.current_name())
    }

    fn session_request(&self) -> Option<(String, serde_json::Value)> {
        let path = format!("/v1/sessions/{}/config", segment(self.session.as_ref()?));
        let field = &self.capability.options[self.slot];
        Some((
            path,
            json!({"configId": field.id, "value": field.current_value}),
        ))
    }

    pub async fn resolve(mut self, route: &Route) -> Result<Capability> {
        let client = route.verified().await?;
        if let Some((path, body)) = self.session_request() {
            let reply: ConfigReply = client.post(&path, &body).await?;
            ensure!(
                reply.config_id == self.capability.options[self.slot].id,
                "The session returned a different option."
            );
            if reply.config_options.iter().any(Field::is_model) {
                self.capability.use_session_fields(reply.config_options);
                return Ok(self.capability);
            }
            if self.model_name().is_some() {
                let _ = self.capability.resolve(client).await;
            }
        } else {
            self.capability.resolve(client).await?;
        }
        Ok(self.capability)
    }
}

impl Capability {
    pub fn draft(&self) -> Option<Draft> {
        let model = self.model()?;
        Some(Draft {
            preferred: (self.harness.id.clone(), model.current_value.clone()),
            parameters: self
                .parameters()
                .iter()
                .map(|field| (field.id.clone(), field.current_value.clone()))
                .collect(),
        })
    }

    fn restore(&mut self, draft: Draft) {
        let (harness, value) = draft.preferred;
        if harness == self.harness.id
            && self
                .model()
                .is_some_and(|model| model.current_value == value)
        {
            self.apply(&draft.parameters);
        }
    }

    async fn resolve(&mut self, client: &Client) -> Result<()> {
        let Some(model) = self.model() else {
            return Ok(());
        };
        let selections = Selections::from([(model.id.clone(), model.current_value.clone())]);
        let resolved = Catalog::fetch(client, Some(&self.harness.id), &selections).await?;
        self.accept_resolution(resolved)
    }

    fn accept_resolution(&mut self, resolved: Catalog) -> Result<()> {
        let Some(model) = self.model() else {
            anyhow::bail!("Choose a model.")
        };
        let Some(updated) = resolved
            .harnesses
            .into_iter()
            .find(|other| other.harness.id == self.harness.id)
        else {
            anyhow::bail!("This harness is no longer available.");
        };
        ensure!(
            !updated.unapplied.contains_key(&model.id)
                && updated.model().is_some_and(|chosen| chosen.id == model.id
                    && chosen.current_value == model.current_value
                    && chosen.supports(&model.current_value)),
            "This model is no longer available on the selected machine."
        );
        *self = updated;
        Ok(())
    }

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
                .filter(|_| !self.unapplied.contains_key(&field.id))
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
        (self.category.as_deref() == Some("model") || self.category.is_none() && self.id == "model")
            && !self.options.is_empty()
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
