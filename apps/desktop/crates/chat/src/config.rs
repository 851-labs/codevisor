use crate::{model_picker::Harness, session::Detail, slash::NativeSkills};
use serde::{Deserialize, Deserializer};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct Choice {
    pub value: String,
    pub name: String,
    #[serde(default, deserialize_with = "crate::nullable")]
    pub group: String,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Setting {
    pub id: String,
    pub name: String,
    #[serde(default, deserialize_with = "crate::nullable")]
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
        Group {
            name: String,
            #[serde(default)]
            group: String,
            options: Vec<Choice>,
        },
    }
    let mut result = Vec::new();
    for entry in Vec::<Entry>::deserialize(deserializer)? {
        match entry {
            Entry::Value(value) => result.push(value),
            Entry::Group {
                name,
                group,
                options,
            } => {
                let provider = if name.is_empty() { group } else { name };
                result.extend(options.into_iter().map(|mut v| {
                    v.group = provider.clone();
                    v
                }));
            }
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
    pub fn offers(&self, value: &str) -> bool {
        self.options.iter().any(|choice| choice.value == value)
    }
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Mode {
    pub id: String,
    pub name: String,
    #[serde(default, deserialize_with = "crate::nullable")]
    canonical_id: String,
}

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Modes {
    pub current_mode_id: String,
    pub available_modes: Vec<Mode>,
}

#[derive(Clone, Debug, Default, Deserialize)]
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

impl Capability {
    pub(crate) fn controls_fit_cache(&self) -> bool {
        let mut remaining = 256 * 1024;
        let mut fits = |bytes| {
            if bytes > remaining {
                return false;
            }
            remaining -= bytes;
            true
        };
        self.modes.as_ref().is_none_or(|m| {
            fits(m.current_mode_id.len())
                && m.available_modes.iter().all(|mode| {
                    fits(
                        size_of::<Mode>()
                            + mode.id.len()
                            + mode.name.len()
                            + mode.canonical_id.len(),
                    )
                })
        }) && self.config_options.iter().all(|s| {
            fits(
                size_of::<Setting>()
                    + s.id.len()
                    + s.name.len()
                    + s.category.len()
                    + s.current_value.len(),
            ) && s.options.iter().all(|choice| {
                fits(
                    size_of::<Choice>()
                        + choice.value.len()
                        + choice.name.len()
                        + choice.group.len(),
                )
            })
        })
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct Catalog {
    pub(crate) harnesses: Vec<Capability>,
    #[serde(skip)]
    pub(crate) preferred_only: bool,
    #[serde(skip)]
    pub(crate) validated_at: Option<std::time::Instant>,
    #[serde(skip)]
    pub(crate) generation: Option<std::sync::Weak<()>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Pick {
    Mode(String),
    Config { id: String, value: String },
}

#[derive(Clone, Default, Debug)]
pub(crate) struct Configuration {
    pub options: Vec<Setting>,
    pub modes: Option<Modes>,
    pub unavailable: Option<String>,
    pub goals: bool,
    pub steering: bool,
    pub is_side_chat: bool,
}

impl Configuration {
    pub fn resolve(detail: &Detail, capability: Option<&Capability>) -> Self {
        let capability = capability.filter(|cap| {
            cap.harness.available()
                && cap
                    .harness
                    .matches_session(detail.session.harness_account_id.as_deref())
        });
        if detail.runner {
            return crate::session::Runner::configuration(detail, capability);
        }
        let mut options = Self::session_options(detail, capability);
        let model = options.iter_mut().find(|setting| setting.model());
        let field = model.as_ref().map_or("model", |option| option.id.as_str());
        let unavailable = detail
            .session
            .unavailable_config_selections
            .get(field)
            .filter(|value| !value.is_empty())
            .or_else(|| {
                capability
                    .filter(|_| detail.fresh())?
                    .unapplied_config_selections
                    .get(field)
            })
            .filter(|value| !value.is_empty())
            .cloned();
        if let Some(model) = model
            && unavailable.is_some()
        {
            model.current_value.clear();
        }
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
            is_side_chat: false,
        }
    }

    fn session_options(detail: &Detail, capability: Option<&Capability>) -> Vec<Setting> {
        let live = detail.options();
        let mut options = if live.is_empty() {
            capability
                .map(|cap| cap.config_options.clone())
                .unwrap_or_default()
        } else {
            live.to_vec()
        };
        let use_saved = live.is_empty() || detail.fresh();
        for option in &mut options {
            if !live.is_empty()
                && option.model()
                && let Some(offered) = capability.and_then(Capability::model)
                && !offered.options.is_empty()
            {
                option.options.clone_from(&offered.options);
            }
            if !use_saved && !option.current_value.is_empty() {
                continue;
            }
            let saved = detail
                .session
                .config_selections
                .get(&option.id)
                .filter(|value| !value.is_empty() && (option.model() || option.offers(value)));
            if let Some(value) = saved {
                option.current_value.clone_from(value);
            } else if option.model() {
                option.current_value.clear();
            }
        }
        Setting::sort(&mut options);
        options
    }

    pub fn selected_model_name<'a>(&'a self, detail: &'a Detail) -> Option<&'a str> {
        let model = self.model()?;
        if model.current_value.is_empty() {
            return None;
        }
        if model.offers(&model.current_value) {
            return Some(model.title());
        }
        if detail.fresh() {
            return None;
        }
        detail
            .options()
            .iter()
            .find(|option| option.model())?
            .options
            .iter()
            .find(|choice| choice.value == model.current_value)
            .map(|choice| choice.name.as_str())
    }

    pub fn requires_selection(&self, detail: &Detail) -> bool {
        if self.unavailable.is_some() {
            return true;
        }
        let Some(model) = self.model() else {
            return false;
        };
        let explicitly_selected = detail
            .session
            .config_selections
            .get(&model.id)
            .is_some_and(|v| !v.is_empty());
        (detail.fresh() || explicitly_selected) && self.selected_model_name(detail).is_none()
    }

    pub fn model(&self) -> Option<&Setting> {
        self.options
            .iter()
            .find(|o| o.model() && !o.options.is_empty())
    }
    pub fn parameters(&self) -> impl Iterator<Item = &Setting> {
        self.options.iter().filter(|o| o.parameter())
    }
    pub fn summary(&self) -> String {
        crate::model_picker::parameter_summary(&self.options).unwrap_or_default()
    }
    pub fn mode_title(&self) -> Option<&str> {
        if let Some(modes) = &self.modes
            && !modes.available_modes.is_empty()
        {
            return Some(
                modes
                    .available_modes
                    .iter()
                    .find(|mode| mode.id == modes.current_mode_id)
                    .map_or("Mode", |mode| mode.name.as_str()),
            );
        }
        self.options
            .iter()
            .find(|s| s.mode() && !s.options.is_empty())
            .map(Setting::title)
    }

    pub fn replace_options(&mut self, mut options: Vec<Setting>) {
        Setting::sort(&mut options);
        self.options = options;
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
    pub account: Option<String>,
    pub cwd: String,
    pub selections: BTreeMap<String, String>,
    pub fresh: bool,
}

impl Scope {
    pub fn same_context(&self, other: &Self) -> bool {
        self.harness == other.harness && self.account == other.account && self.cwd == other.cwd
    }

    pub fn new(d: &Detail) -> Self {
        Self {
            harness: d.session.harness_id.clone(),
            account: d.session.harness_account_id.clone(),
            cwd: d.session.cwd.clone(),
            selections: d.session.config_selections.clone(),
            fresh: d.fresh(),
        }
    }
    pub fn path(&self) -> String {
        let harness = (!self.fresh || !self.selections.is_empty()).then_some(self.harness.as_str());
        crate::model_picker::capability_path(Some(&self.cwd), harness, &self.selections)
    }
}
