use anyhow::{Context as _, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use url::Url;

#[derive(Deserialize)]
pub(super) struct Field {
    pub key: String,
    pub label: String,
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    generated: bool,
    #[serde(default)]
    default: Value,
    #[serde(default)]
    pub choices: Vec<Choice>,
    pub placeholder: Option<String>,
    pub help: Option<String>,
    when: Option<Condition>,
    min: Option<f64>,
    max: Option<f64>,
}

#[derive(Deserialize)]
pub(super) struct Choice {
    pub label: String,
    pub value: String,
}

#[derive(Deserialize)]
struct Condition {
    key: String,
    value: Value,
    op: String,
}

impl Field {
    pub fn callback() -> Self {
        Self {
            key: "callbackUrl".into(),
            label: "Callback URL".into(),
            kind: "secret".into(),
            required: true,
            generated: false,
            default: Value::Null,
            choices: Vec::new(),
            placeholder: None,
            help: None,
            when: None,
            min: None,
            max: None,
        }
    }

    pub fn initial(&self) -> String {
        match self.kind.as_str() {
            "boolean" => self.default.as_bool().unwrap_or(false).to_string(),
            "secret" => String::new(),
            _ => string(&self.default),
        }
    }

    pub fn needs_input(&self) -> bool {
        self.required && !self.generated && self.initial().trim().is_empty()
    }

    pub fn safe_for_link(&self) -> bool {
        !self.generated && self.kind != "secret"
    }

    pub fn text_input(&self) -> bool {
        !matches!(self.kind.as_str(), "boolean" | "choice")
    }

    pub fn visible(&self, fields: &[Field], get: impl Fn(usize) -> String) -> bool {
        if self.generated {
            return false;
        }
        let Some(condition) = &self.when else {
            return true;
        };
        let source = fields.iter().position(|f| f.key == condition.key).map(get);
        let equals = source.as_deref() == Some(&string(&condition.value));
        if condition.op == "neq" {
            !equals
        } else {
            equals
        }
    }

    pub fn submission(&self, input: &str) -> Result<Option<Value>> {
        let text = input.trim();
        if text.is_empty() {
            ensure!(!self.required, "Enter a value for {}.", self.label);
            return Ok(None);
        }
        self.parse(text).map(Some)
    }

    fn parse(&self, text: &str) -> Result<Value> {
        let label = &self.label;
        match self.kind.as_str() {
            "boolean" => Ok(json!(text == "true")),
            "number" => {
                let n = text
                    .parse::<f64>()
                    .ok()
                    .filter(|n| n.is_finite())
                    .context("Enter a valid number.")?;
                ensure!(
                    self.min.is_none_or(|min| min <= n) && self.max.is_none_or(|max| max >= n),
                    "{label} is outside the allowed range."
                );
                Ok(json!(n))
            }
            "url" => {
                ensure!(web_url(text), "Enter a web address for {label}.");
                Ok(json!(text))
            }
            "choice" => {
                ensure!(
                    self.choices.iter().any(|c| c.value == text),
                    "Select an option for {label}."
                );
                Ok(json!(text))
            }
            _ => Ok(json!(text)),
        }
    }
}

pub(super) fn values(fields: &[Field], get: impl Fn(usize) -> String) -> Result<Value> {
    let mut values = json!({});
    for (i, field) in fields.iter().enumerate() {
        if !field.visible(fields, &get) {
            continue;
        }
        if let Some(value) = field.submission(&get(i))? {
            values[&field.key] = value;
        }
    }
    Ok(values)
}

pub(super) fn web_url(text: &str) -> bool {
    Url::parse(text).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

fn string(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Bool(_) | Value::Number(_) => value.to_string(),
        _ => String::new(),
    }
}
