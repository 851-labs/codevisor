use super::*;
use anyhow::{Context as _, ensure};

#[derive(Clone, Deserialize)]
pub(super) struct ConfigField {
    key: String,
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

#[derive(Clone, Deserialize)]
struct Choice {
    value: String,
    label: String,
}
#[derive(Clone, Deserialize)]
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

fn input_key(key: &str) -> String {
    format!("config:{key}")
}

pub(super) fn fields(
    mut form: Form,
    config: &[ConfigField],
    values: &Value,
    secrets: &[String],
) -> Form {
    for f in config.iter().filter(|f| !f.generated) {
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
    form
}

pub(super) fn submitted(config: &[ConfigField], values: &Values) -> Result<Value> {
    let mut result = json!({});
    for field in config.iter().filter(|f| !f.generated) {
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
                ensure!(url::Url::parse(value).is_ok_and(|url|matches!(url.scheme(),"http"|"https")&&url.has_host()),"Enter a valid web address.");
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
    fn config_preserves_types_and_omits_blank_and_generated_secrets() {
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
                (input_key("id"), "ignored".into()),
            ]
            .into(),
        );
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
