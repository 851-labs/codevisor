use crate::{session::Detail, slash::NativeSkills};
use serde::{Deserialize, Deserializer};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Deserialize)]
pub struct Choice {
    pub value: String,
    pub name: String,
    #[serde(default)]
    pub group: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Setting {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub category: String,
    pub current_value: String,
    #[serde(deserialize_with = "flatten_options")]
    pub options: Vec<Choice>,
}

fn flatten_options<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Vec<Choice>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Entry {
        Value(Choice),
        Group { name: String, options: Vec<Choice> },
    }
    let mut result = Vec::new();
    for entry in Vec::<Entry>::deserialize(deserializer)? {
        match entry {
            Entry::Value(value) => result.push(value),
            Entry::Group { name, options } => result.extend(options.into_iter().map(|mut v| {
                v.group = name.clone();
                v
            })),
        }
    }
    Ok(result)
}

impl Setting {
    pub fn model(&self) -> bool {
        self.id == "model" || self.category == "model"
    }
    pub fn mode(&self) -> bool {
        self.id == "mode" || self.category == "mode"
    }
    pub fn title(&self) -> &str {
        self.options
            .iter()
            .find(|opt| opt.value == self.current_value)
            .map_or(&self.current_value, |opt| &opt.name)
    }
    fn order(&self) -> u8 {
        match self.category.as_str() {
            "thought_level" => 0,
            "speed" => 1,
            "model_config" => 2,
            _ => 3,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Mode {
    pub id: String,
    pub name: String,
    #[serde(default, deserialize_with = "crate::nullable")]
    canonical_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Modes {
    pub current_mode_id: String,
    pub available_modes: Vec<Mode>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct Harness {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct Capability {
    pub harness: Harness,
    pub modes: Option<Modes>,
    pub config_options: Vec<Setting>,
    pub supports_goals: bool,
    pub supports_steering: bool,
    pub skills: Option<NativeSkills>,
    pub inspection_failed: bool,
    pub unapplied_config_selections: BTreeMap<String, String>,
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct Catalog {
    pub harnesses: Vec<Capability>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Pick {
    Mode(String),
    Config {
        id: String,
        value: String,
    },
    Switch {
        harness: String,
        id: String,
        value: String,
    },
}

#[derive(Default, Debug)]
pub(crate) struct Configuration {
    pub options: Vec<Setting>,
    pub modes: Option<Modes>,
    pub unavailable: Option<String>,
    pub goals: bool,
    pub steering: bool,
}

impl Configuration {
    pub fn resolve(detail: &Detail, capability: Option<&Capability>) -> Self {
        let catalog = capability
            .map(|c| c.config_options.as_slice())
            .unwrap_or_default();
        let live = detail.options();
        let mut options = if live.is_empty() {
            catalog.to_vec()
        } else {
            live.to_vec()
        };
        let mut unavailable = detail
            .session
            .unavailable_config_selections
            .get("model")
            .cloned();
        for option in &mut options {
            if option.model() {
                if let Some(offered) = catalog.iter().find(|s| s.model() && !s.options.is_empty()) {
                    option.options.clone_from(&offered.options);
                }
                unavailable = detail
                    .session
                    .unavailable_config_selections
                    .get(&option.id)
                    .or_else(|| capability?.unapplied_config_selections.get(&option.id))
                    .filter(|v| !v.is_empty())
                    .cloned();
            }
            if let Some(saved) = detail.session.config_selections.get(&option.id)
                && !saved.is_empty()
                && (live.is_empty() || option.current_value.is_empty())
            {
                option.current_value.clone_from(saved);
            }
            if option.model() && unavailable.is_some() {
                option.current_value.clear();
            }
        }
        options.sort_by(|a, b| (a.order(), &a.name).cmp(&(b.order(), &b.name)));
        let mut modes = capability.and_then(|c| c.modes.clone());
        if let (Some(modes), Some(current)) = (&mut modes, detail.current_mode()) {
            modes.current_mode_id = current.to_owned();
        }
        Self {
            options,
            modes,
            unavailable,
            goals: detail.goal.is_some() || capability.is_some_and(|c| c.supports_goals),
            steering: capability.is_some_and(|c| c.supports_steering),
        }
    }
    pub fn requires_selection(&self, detail: &Detail) -> bool {
        if self.unavailable.is_some() {
            return true;
        }
        self.model().is_some_and(|model| {
            (detail.fresh()
                || detail
                    .session
                    .config_selections
                    .get(&model.id)
                    .is_some_and(|v| !v.is_empty()))
                && (model.current_value.is_empty()
                    || (detail.fresh()
                        && !model.options.iter().any(|v| v.value == model.current_value)))
        })
    }

    pub fn model(&self) -> Option<&Setting> {
        self.options
            .iter()
            .find(|o| o.model() && !o.options.is_empty())
    }
    pub fn parameters(&self) -> impl Iterator<Item = &Setting> {
        self.options
            .iter()
            .filter(|o| !o.model() && !o.mode() && !o.options.is_empty())
    }
    pub fn summary(&self) -> String {
        let values = self
            .parameters()
            .filter(|o| {
                !((o.id == "speed" || o.category == "speed") && o.current_value == "standard")
            })
            .map(Setting::title)
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>();
        if values.is_empty() {
            "Options".into()
        } else {
            values.join(" · ")
        }
    }
    pub fn plan(&self) -> Option<(bool, Pick)> {
        if let Some(modes) = &self.modes {
            let available = &modes.available_modes;
            let plan = available.iter().find(|m| m.canonical_id == "plan");
            let build = available
                .iter()
                .find(|m| m.canonical_id == "fullAccess")
                .or_else(|| available.iter().find(|m| m.canonical_id != "plan"));
            if let (Some(plan), Some(build)) = (plan, build) {
                let on = modes.current_mode_id == plan.id;
                return Some((
                    on,
                    Pick::Mode(if on { &build.id } else { &plan.id }.clone()),
                ));
            }
        }
        let setting = self.options.iter().find(|s| s.mode())?;
        let plan = setting.options.iter().find(|opt| {
            [&opt.name, &opt.value]
                .iter()
                .any(|s| s.to_lowercase().starts_with("plan"))
        })?;
        let build = setting
            .options
            .iter()
            .find(|opt| {
                [&opt.name, &opt.value].iter().any(|s| {
                    let normalized = s.to_lowercase().replace([' ', '-', '_'], "");
                    ["fullaccess", "bypass", "yolo"]
                        .iter()
                        .any(|v| normalized.contains(v))
                })
            })
            .or_else(|| setting.options.iter().find(|opt| opt.value != plan.value))?;
        let on = setting.current_value == plan.value;
        Some((
            on,
            Pick::Config {
                id: setting.id.clone(),
                value: if on { &build.value } else { &plan.value }.clone(),
            },
        ))
    }
    pub fn persistent(&self, previous: Option<&str>) -> Option<(bool, Pick)> {
        if self.model()?.current_value.is_empty() {
            return None;
        }
        let setting = self.parameters().find(|o| {
            o.category == "thought_level" && o.options.iter().any(|v| v.value == "persistent")
        })?;
        let mut others = setting.options.iter().filter(|o| o.value != "persistent");
        let restore = others
            .clone()
            .find(|o| Some(o.value.as_str()) == previous)
            .or_else(|| others.next())?;
        let on = setting.current_value == "persistent";
        Some((
            on,
            Pick::Config {
                id: setting.id.clone(),
                value: if on {
                    restore.value.clone()
                } else {
                    "persistent".into()
                },
            },
        ))
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Scope {
    pub harness: String,
    cwd: String,
    pub selections: BTreeMap<String, String>,
    pub fresh: bool,
}

impl Scope {
    pub fn new(d: &Detail) -> Self {
        Self {
            harness: d.session.harness_id.clone(),
            cwd: d.session.cwd.clone(),
            selections: d.session.config_selections.clone(),
            fresh: d.fresh(),
        }
    }
    pub fn path(&self) -> String {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query.append_pair("cwd", &self.cwd);
        if !self.fresh || !self.selections.is_empty() {
            query.append_pair("harnessId", &self.harness);
            for (key, value) in &self.selections {
                query.append_pair(&format!("config.{key}"), value);
            }
        }
        format!("/v1/capabilities?{}", query.finish())
    }
}
