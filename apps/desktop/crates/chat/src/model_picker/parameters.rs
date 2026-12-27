use std::collections::BTreeMap;

use crate::Setting;

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum Parameter {
    Reasoning,
    Speed,
    ModelConfig,
    Other,
}

impl Setting {
    #[cfg(feature = "ui-frames")]
    pub fn frame_effort(&self) -> bool {
        self.parameter() && self.kind() == Parameter::Reasoning
    }

    pub(crate) fn parameter(&self) -> bool {
        !self.model() && !self.mode() && !self.options.is_empty()
    }

    pub(crate) fn model_setting(&self) -> bool {
        self.parameter() && self.kind() != Parameter::Other
    }

    fn kind(&self) -> Parameter {
        match (self.category.as_str(), self.id.as_str()) {
            ("thought_level", _) | ("", "thought_level" | "reasoning" | "effort") => {
                Parameter::Reasoning
            }
            ("speed", _) | ("", "speed") => Parameter::Speed,
            ("model_config", _) => Parameter::ModelConfig,
            _ => Parameter::Other,
        }
    }

    pub(crate) fn sort(options: &mut [Setting]) {
        options.sort_by(|a, b| (a.kind(), &a.name).cmp(&(b.kind(), &b.name)));
    }
}

pub fn apply_selections(options: &mut [Setting], selections: &mut BTreeMap<String, String>) {
    selections.retain(|id, value| {
        let Some(option) = options.iter_mut().find(|s| s.id == *id && !s.model()) else {
            return false;
        };
        if !option.offers(value) {
            return false;
        }
        option.current_value.clone_from(value);
        true
    });
    Setting::sort(options);
}

pub fn parameter_summary(options: &[Setting]) -> Option<String> {
    let mut parameters = options.iter().filter(|s| s.parameter()).peekable();
    parameters.peek()?;
    let summary = parameters
        .filter(|o| !((o.id == "speed" || o.category == "speed") && o.current_value == "standard"))
        .map(Setting::title)
        .filter(|name| !name.is_empty())
        .collect::<Vec<_>>()
        .join(" · ");
    Some(if summary.is_empty() {
        "Options".into()
    } else {
        summary
    })
}
