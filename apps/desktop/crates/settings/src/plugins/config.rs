use super::*;
use anyhow::{Context as _, ensure};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};

#[derive(Clone, Deserialize, PartialEq)]
pub(super) struct ConfigField {
    pub key: String,
    label: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(default)]
    required: bool,
    #[serde(default)]
    generated: bool,
    #[serde(default)]
    default: Value,
    #[serde(default)]
    choices: Vec<Choice>,
    placeholder: Option<String>,
    help: Option<String>,
    min: Option<f64>,
    max: Option<f64>,
    when: Option<Condition>,
}

#[derive(Clone, Deserialize, PartialEq)]
struct Choice {
    value: String,
    label: String,
}
#[derive(Clone, Deserialize, PartialEq)]
struct Condition {
    key: String,
    op: String,
    value: Value,
}

fn string(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Bool(_) | Value::Number(_) => value.to_string(),
        _ => String::new(),
    }
}

pub(super) fn input_key(key: &str) -> String {
    format!("config:{key}")
}

fn generated_value() -> Option<String> {
    let mut bytes = [0; 24];
    getrandom::fill(&mut bytes).ok()?;
    Some(URL_SAFE_NO_PAD.encode(bytes))
}

pub(super) fn fields(
    mut form: Form,
    config: &[ConfigField],
    values: &Value,
    secrets: &[String],
) -> Form {
    for f in config {
        let saved = secrets.contains(&f.key);
        let value = values.get(&f.key).unwrap_or(&f.default);
        let mut input = Field::new(input_key(&f.key), f.label.clone())
            .hint(f.placeholder.clone().unwrap_or_default())
            .help(f.help.clone().unwrap_or_default());
        if f.required && !saved {
            input = input.required();
        }
        if let Some(condition) = &f.when {
            input = input.when(
                input_key(&condition.key),
                string(&condition.value),
                condition.op == "eq",
            );
        }
        input = match f.kind.as_str() {
            "secret" if saved => input.secret().hint("Leave blank to keep the saved value"),
            "secret" if f.generated => match generated_value() {
                Some(value) => {
                    let hint = "Copy this value before saving. You won’t be able to view it later.";
                    let help = f
                        .help
                        .as_ref()
                        .map_or_else(|| hint.to_owned(), |text| format!("{text} {hint}"));
                    input.generated(value).help(help)
                }
                None => input
                    .secret()
                    .required()
                    .hint("Couldn’t generate a value. Enter one to continue."),
            },
            "secret" => input.secret(),
            "boolean" => input.toggle(value.as_bool().unwrap_or(false)),
            "choice" => input.initial(string(value)).choice(
                f.choices
                    .iter()
                    .map(|c| (c.value.clone(), c.label.clone()))
                    .collect(),
            ),
            _ => input.initial(string(value)),
        };
        form = form.field(input);
    }
    form.require_complete()
}

impl ConfigField {
    pub fn needs_input(&self) -> bool {
        self.required && !self.generated && self.default.is_null()
    }

    pub fn complete(&self, values: &Values) -> bool {
        let key = input_key(&self.key);
        !self.needs_input()
            || values.optional(&key).is_some()
            || (self.when.is_some() && !values.0.contains_key(&key))
    }

    pub fn safe_for_link(&self) -> bool {
        self.kind != "secret" && !self.generated
    }
}

pub(super) fn submitted(config: &[ConfigField], values: &Values) -> Result<Value> {
    let mut result = json!({});
    for field in config {
        let Some(value) = values.optional(&input_key(&field.key)) else {
            continue;
        };
        result[&field.key] = match field.kind.as_str() {
            "number" => {
                let n = value
                    .parse::<f64>()
                    .ok()
                    .filter(|n| n.is_finite())
                    .context("Enter a valid number.")?;
                ensure!(
                    field.min.is_none_or(|min| n >= min) && field.max.is_none_or(|max| n <= max),
                    "{} is outside the allowed range.",
                    field.label
                );
                json!(n)
            }
            "boolean" => json!(value == "true"),
            "url" => {
                ensure!(
                    !value.chars().any(char::is_control)
                        && url::Url::parse(value).is_ok_and(|url| matches!(
                            url.scheme(),
                            "http" | "https"
                        ) && url.has_host()
                            && url.username().is_empty()
                            && url.password().is_none()),
                    "Enter a valid web address without embedded credentials."
                );
                json!(value)
            }
            "choice" => {
                ensure!(
                    field.choices.iter().any(|option| option.value == value),
                    "Choose a value for {}.",
                    field.label
                );
                json!(value)
            }
            _ => json!(value),
        };
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn url_and_choice_fields_reject_unsafe_or_unknown_values() {
        let fields: Vec<ConfigField> = serde_json::from_value(json!([
            {"key":"url","type":"url","label":"Host"},
            {"key":"mode","type":"choice","label":"Mode","choices":[{"label":"One","value":"one"}]}
        ]))
        .unwrap();
        let mut values = Values(
            [
                (input_key("url"), "https://example.test".into()),
                (input_key("mode"), "one".into()),
            ]
            .into(),
        );
        assert!(submitted(&fields, &values).is_ok());
        values.0.insert(input_key("mode"), "unknown".into());
        assert!(submitted(&fields, &values).is_err());
        values.0.remove(&input_key("mode"));
        for url in [
            "https://user:fixture@example.test",
            "https://example.test/\nnext",
            "file:///example",
        ] {
            values.0.insert(input_key("url"), url.into());
            assert!(submitted(&fields, &values).is_err());
        }
    }

    #[test]
    fn config_preserves_types_and_only_omits_blank_secrets() {
        let fields: Vec<ConfigField> = serde_json::from_value(json!([
            {"key":"limit","type":"number","label":"Limit","min":1,"max":10},
            {"key":"enabled","type":"boolean","label":"Allow"},
            {"key":"token","type":"secret","label":"Token","required":true},
            {"key":"id","type":"secret","label":"ID","generated":true}
        ]))
        .unwrap();
        let mut input = Values(
            [
                (input_key("limit"), "10".into()),
                (input_key("enabled"), "false".into()),
                (input_key("token"), "".into()),
                (input_key("id"), "generated-fixture".into()),
            ]
            .into(),
        );
        assert_eq!(
            submitted(&fields, &input).unwrap(),
            json!({"limit":10.0,"enabled":false,"id":"generated-fixture"})
        );
        input.0.insert(input_key("id"), String::new());
        assert_eq!(
            submitted(&fields, &input).unwrap(),
            json!({"limit":10.0,"enabled":false})
        );
        for invalid in ["NaN", "0", "11"] {
            input.0.insert(input_key("limit"), invalid.into());
            assert!(submitted(&fields, &input).is_err());
        }
    }
}
