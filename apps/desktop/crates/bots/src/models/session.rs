use super::{Capability, Catalog, Field, Harness, Selections, capability_path};
use crate::conversation::Bot;
use anyhow::Result;
use desktop_core::{Client, segment};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionState {
    state_updates: Vec<Update>,
}

#[derive(Deserialize)]
#[serde(tag = "sessionUpdate")]
enum Update {
    #[serde(rename = "config_option_update")]
    Options {
        #[serde(rename = "configOptions")]
        fields: Vec<Field>,
    },
    #[serde(other)]
    Other,
}

impl SessionState {
    fn latest(self) -> Option<Vec<Field>> {
        self.state_updates
            .into_iter()
            .rev()
            .find_map(|update| match update {
                Update::Options { fields } => Some(fields),
                Update::Other => None,
            })
    }
}

impl Catalog {
    pub(super) async fn for_session(client: &Client, bot: &Bot) -> Result<Self> {
        let path = capability_path(Some(&bot.harness_id), &bot.config_selections);
        let state = format!(
            "/v1/sessions/{}/transcript?limit=1",
            segment(&bot.session_id)
        );
        let (catalog, live) = tokio::join!(
            client.get::<Self>(&path),
            client.get::<SessionState>(&state),
        );
        Self::session_catalog(
            catalog,
            &bot.harness_id,
            &bot.config_selections,
            live.ok().and_then(SessionState::latest),
        )
    }

    fn session_catalog(
        catalog: Result<Self>,
        harness: &str,
        saved: &Selections,
        options: Option<Vec<Field>>,
    ) -> Result<Self> {
        let Some(fields) = options.filter(|options| options.iter().any(Field::is_model)) else {
            let mut catalog = catalog?;
            catalog.normalize(Some(harness), saved);
            return Ok(catalog);
        };
        let mut active = catalog
            .ok()
            .and_then(|catalog| {
                catalog
                    .harnesses
                    .into_iter()
                    .find(|c| c.harness.id == harness)
            })
            .unwrap_or_else(|| Capability {
                harness: Harness {
                    id: harness.to_owned(),
                    name: harness.to_owned(),
                    enabled: None,
                    readiness: None,
                },
                options: Vec::new(),
                unapplied: Selections::new(),
            });
        active.use_session_fields(fields);
        Ok(Self {
            harnesses: vec![active],
            active: 0,
        })
    }
}

impl Capability {
    pub(super) fn use_session_fields(&mut self, mut fields: Vec<Field>) {
        if let Some(model) = fields.iter_mut().find(|f| f.is_model())
            && let Some(available) = self.model().filter(|m| m.id == model.id)
            && available.supports(&model.current_value)
            && model
                .options
                .iter()
                .all(|choice| available.supports(&choice.value))
        {
            model.options.clone_from(&available.options);
        }
        self.options = fields;
        self.apply(&Selections::new());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn latest_session_options_override_stale_bot_settings_without_switching_harnesses() {
        let model = |value: &str| {
            json!({
                "id":"model", "name":"Model", "currentValue":value,
                "options":[{"value":"one","name":"One"},{"value":"two","name":"Two"}]
            })
        };
        let catalog: Catalog = serde_json::from_value(json!({"harnesses":[
            {"harness":{"id":"other","name":"Other"},"configOptions":[model("one")]},
            {"harness":{"id":"active","name":"Active"},"configOptions":[model("one")]}
        ]}))
        .unwrap();
        let session: SessionState = serde_json::from_value(json!({"stateUpdates":[
            {"sessionUpdate":"config_option_update","configOptions":[model("one")]},
            {"sessionUpdate":"config_option_update","configOptions":[model("two"),
                {"id":"level","name":"Effort","currentValue":"low","options":[{"value":"low","name":"Low"}]}
            ]},
            {"sessionUpdate":"current_mode_update","currentModeId":"edit"}
        ]})).unwrap();
        let catalog = Catalog::session_catalog(
            Ok(catalog),
            "active",
            &Selections::from([("model".into(), "one".into())]),
            session.latest(),
        )
        .unwrap();
        let selected = catalog.selected().unwrap();
        assert_eq!(selected.harness.id, "active");
        assert_eq!(catalog.harnesses.len(), 1);
        assert_eq!(selected.model().unwrap().current_name(), "Two");
        assert_eq!(selected.parameters()[0].current_name(), "Low");
    }

    #[test]
    fn session_settings_still_offer_live_models_when_discovery_is_down() {
        let live = serde_json::from_value(json!([{
            "id":"model", "name":"Model", "currentValue":"current",
            "options":[{"value":"current","name":"Current"},{"value":"other","name":"Other"}]
        }]))
        .unwrap();
        let offline = || Err(anyhow::anyhow!("discovery unavailable"));
        let saved = Selections::new();
        let session = Catalog::session_catalog(offline(), "cli", &saved, Some(live)).unwrap();
        let selected = session.selected().unwrap();
        assert_eq!(selected.harness.id, "cli");
        assert_eq!(selected.model().unwrap().current_name(), "Current");
        assert!(Catalog::session_catalog(offline(), "cli", &saved, None).is_err());
    }
}
