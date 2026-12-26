use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use url::Url;

pub(crate) type Values = BTreeMap<String, Value>;
pub(crate) type Limits = BTreeMap<String, f64>;

#[derive(Clone, Deserialize, Serialize, PartialEq)]
#[serde(untagged)]
pub(crate) enum Value {
    Text(String),
    Number(f64),
    Flag(bool),
}

impl Value {
    pub fn text(&self) -> String {
        match self {
            Self::Text(value) => value.clone(),
            Self::Number(number) => number.to_string(),
            Self::Flag(flag) => flag.to_string(),
        }
    }
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    #[default]
    String,
    Secret,
    Url,
    Number,
    Boolean,
    Choice,
    Machine,
    #[serde(other)]
    Unsupported,
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Section {
    #[default]
    Main,
    Lifecycle,
    Advanced,
}

#[derive(Clone, Deserialize)]
pub(crate) struct Choice {
    pub value: String,
    pub label: String,
    #[serde(rename = "hourlyRateUSD")]
    pub price: Option<f64>,
}

impl Choice {
    pub fn new(value: impl Into<String>, label: impl Into<String>) -> Self {
        Self {
            value: value.into(),
            label: label.into(),
            price: None,
        }
    }

    pub fn hourly_cost(&self, count: u32) -> Option<f64> {
        let cost = self.price? * f64::from(count);
        (count > 0 && cost.is_finite() && cost >= 0.).then_some(cost)
    }

    pub fn title(&self) -> String {
        match self.hourly_cost(1) {
            Some(rate) => format!("{} · ${rate:.2}/hr", self.label),
            None => self.label.clone(),
        }
    }
}

#[derive(Clone, Deserialize)]
pub(crate) struct Condition {
    key: String,
    value: String,
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Field {
    pub key: String,
    pub label: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    pub required: bool,
    #[serde(default)]
    pub section: Section,
    pub default: Option<Value>,
    pub choices: Option<Vec<Choice>>,
    pub placeholder: Option<String>,
    pub help: Option<String>,
    pub description: Option<String>,
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub steps: Option<Vec<f64>>,
    pub fallback_max: Option<f64>,
    pub unit: Option<String>,
    pub capability: Option<String>,
    pub visible_when: Option<Condition>,
    pub replaced_by: Option<String>,
    #[serde(default)]
    pub supports_image_install: bool,
}

#[derive(Deserialize, Default)]
pub(crate) struct Options {
    #[serde(default)]
    pub maximums: Limits,
    #[serde(default)]
    pub choices: BTreeMap<String, Vec<Choice>>,
}

impl Field {
    pub fn text(key: &str, label: &str, required: bool) -> Self {
        Self {
            key: key.into(),
            label: label.into(),
            required,
            ..Self::default()
        }
    }

    pub fn choice(key: &str, label: &str, choices: Vec<Choice>) -> Self {
        Self {
            kind: Kind::Choice,
            choices: Some(choices),
            ..Self::text(key, label, true)
        }
    }

    pub fn secret(&self) -> bool {
        self.kind == Kind::Secret || self.key.eq_ignore_ascii_case("password")
    }

    pub fn prompt(&self, saved: bool) -> String {
        if saved && self.secret() {
            return "Saved".into();
        }
        if let Some(placeholder) = &self.placeholder {
            return placeholder.clone();
        }
        if self.secret() {
            return String::new();
        }
        match &self.default {
            Some(default) => default.text(),
            None if !self.required => "Optional".into(),
            None => String::new(),
        }
    }

    pub fn awaiting_choices(&self) -> bool {
        self.kind == Kind::Choice && self.choices.is_none()
    }

    pub fn text_input(&self) -> bool {
        self.choices.is_none()
            && matches!(
                self.kind,
                Kind::String | Kind::Url | Kind::Secret | Kind::Number
            )
    }

    pub fn selection(&self, choice: &Choice) -> Value {
        if self.kind == Kind::Number
            && let Ok(number) = choice.value.parse()
        {
            Value::Number(number)
        } else {
            Value::Text(choice.value.clone())
        }
    }

    pub fn applicable(&self, values: &Values) -> bool {
        self.visible_when.as_ref().is_none_or(|condition| {
            matches!(values.get(&condition.key), Some(Value::Text(value)) if *value == condition.value)
        })
    }

    pub fn visible(&self, values: &Values) -> bool {
        self.applicable(values)
            && !self.awaiting_choices()
            && !self
                .replaced_by
                .as_ref()
                .is_some_and(|key| values.get(key).is_some_and(|v| !v.text().trim().is_empty()))
    }

    pub fn fit(&mut self, draft: &mut Values, saved: &Values, options: &Options) {
        let maximum = options.maximums.get(&self.key).copied();
        let original = saved.get(&self.key);
        let current = draft.get(&self.key).map(Value::text).unwrap_or_default();
        if let Some(steps) = &self.steps {
            let saved_num = original.and_then(|v| v.text().parse().ok());
            let choices = self.step_choices(steps, maximum, saved_num);
            let wanted = current.parse::<f64>().unwrap_or(f64::NEG_INFINITY);
            if let Some(value) = choices
                .iter()
                .copied()
                .min_by(|a, b| (a - wanted).abs().total_cmp(&(b - wanted).abs()))
            {
                draft.insert(self.key.clone(), Value::Number(value));
            }
            self.choices = Some(
                choices
                    .iter()
                    .map(|v| {
                        let label = match &self.unit {
                            Some(unit) => format!("{v} {unit}"),
                            None => v.to_string(),
                        };
                        Choice::new(v.to_string(), label)
                    })
                    .collect(),
            );
            return;
        }
        if let Some(offered) = options.choices.get(&self.key).filter(|c| !c.is_empty())
            && !self.secret()
        {
            let mut choices = offered.clone();
            if !current.is_empty() && !choices.iter().any(|c| c.value == current) {
                choices.push(Choice::new(&current, &current));
            }
            self.choices = Some(choices);
        }
        if let (Some(limit), Some(choices)) = (maximum, &mut self.choices) {
            let saved = original.map(Value::text);
            choices.retain(|c| {
                Some(&c.value) == saved.as_ref() || !c.value.parse::<f64>().is_ok_and(|v| v > limit)
            });
            if !current.is_empty()
                && !choices.iter().any(|c| c.value == current)
                && let Some(fit) = choices
                    .iter()
                    .rev()
                    .find(|c| c.value.parse::<f64>().is_ok())
            {
                draft.insert(self.key.clone(), Value::Text(fit.value.clone()));
            }
        } else if let Some(limit) = maximum {
            self.max = Some(self.max.unwrap_or(limit).min(limit));
        }
    }

    fn step_choices(&self, steps: &[f64], maximum: Option<f64>, saved: Option<f64>) -> Vec<f64> {
        let min = self
            .min
            .or_else(|| steps.first().copied())
            .unwrap_or_default();
        let fallback = self
            .fallback_max
            .or_else(|| steps.last().copied())
            .or(self.max)
            .unwrap_or(min);
        let top = maximum.unwrap_or_else(|| fallback.max(saved.unwrap_or(min)));
        let top = top.min(self.max.unwrap_or(top)).max(min);
        let mut allowed: Vec<_> = steps
            .iter()
            .copied()
            .filter(|n| *n >= min && *n <= top)
            .collect();
        if allowed.last() != Some(&top) {
            allowed.push(top);
        }
        allowed
    }

    fn parse(&self, raw: &str) -> Result<Value, String> {
        let raw = raw.trim();
        if let Some(choices) = &self.choices
            && !choices.iter().any(|c| c.value == raw)
        {
            return Err(format!("Choose a valid {}.", self.label.to_lowercase()));
        }
        match self.kind {
            Kind::Boolean => Ok(Value::Flag(raw == "true")),
            Kind::Number => {
                let Some(value) = raw.parse::<f64>().ok().filter(|n| n.is_finite()) else {
                    return Err(format!("{} must be a number.", self.label));
                };
                if let Some(min) = self.min
                    && value < min
                {
                    return Err(format!("{} must be at least {min}.", self.label));
                }
                if let Some(max) = self.max
                    && value > max
                {
                    return Err(format!("{} must be at most {max}.", self.label));
                }
                Ok(Value::Number(value))
            }
            Kind::Url
                if !Url::parse(raw).is_ok_and(|url| {
                    matches!(url.scheme(), "http" | "https")
                        && url.has_host()
                        && url.username().is_empty()
                        && url.password().is_none()
                }) =>
            {
                Err("Use an HTTP or HTTPS URL without embedded credentials.".into())
            }
            Kind::Unsupported => Err("Update Codevisor to edit this field.".into()),
            _ => Ok(Value::Text(raw.into())),
        }
    }
}

pub(crate) fn initial_values(fields: &[Field], saved: &Values) -> Values {
    fields
        .iter()
        .filter(|field| !field.secret())
        .filter_map(|field| {
            let value = saved
                .get(&field.key)
                .or(field.default.as_ref())
                .cloned()
                .or_else(|| (field.kind == Kind::Boolean).then_some(Value::Flag(false)))?;
            Some((field.key.clone(), value))
        })
        .collect()
}

#[derive(Clone)]
pub(crate) struct Invalid {
    pub key: String,
    pub message: String,
}

impl Invalid {
    pub fn at(key: &str, message: impl Into<String>) -> Self {
        Self {
            key: key.into(),
            message: message.into(),
        }
    }
}

pub(crate) fn validated(
    fields: &[Field],
    draft: &Values,
    secrets: &[String],
) -> Result<Values, Invalid> {
    let mut result = Values::new();
    for field in fields.iter().filter(|f| f.applicable(draft)) {
        let value = draft.get(&field.key).map(Value::text).unwrap_or_default();
        if value.trim().is_empty() {
            if field.required
                && !(field.secret() && secrets.contains(&field.key))
                && !field.awaiting_choices()
            {
                return Err(Invalid::at(
                    &field.key,
                    format!("{} is required.", field.label),
                ));
            }
            continue;
        }
        let parsed = field
            .parse(&value)
            .map_err(|message| Invalid::at(&field.key, message))?;
        result.insert(field.key.clone(), parsed);
    }
    Ok(result)
}
