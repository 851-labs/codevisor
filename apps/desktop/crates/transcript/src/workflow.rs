use crate::tool::{Tool, array};
use serde_json::Value;

mod artwork;
pub(crate) use artwork::Artwork;

#[derive(Debug)]
pub(crate) enum Integration {
    Discovery,
    Skills,
    Workflow {
        named: bool,
        icon: Option<Box<Artwork>>,
    },
}

impl Tool {
    pub(crate) fn standalone_workflow(&self) -> bool {
        matches!(
            self.integration,
            Some(Integration::Skills | Integration::Workflow { named: true, .. })
        )
    }

    pub(super) fn workflow(&mut self, payload: &Value) -> bool {
        let execution = &payload["_meta"]["codevisorExecution"];
        let name = self.title.trim().to_ascii_lowercase();
        if name.bytes().filter(|&c| c != b'_').eq("toolsearch".bytes()) {
            self.integration = Some(Integration::Discovery);
            self.title = if self.settled() {
                "Searched available tools"
            } else {
                "Searching available tools…"
            }
            .into();
            return false;
        }
        let operation = [
            "mcp__codevisor__",
            "codevisor__",
            "codevisor.",
            "codevisor_",
            "mcp__herdman__",
            "herdman.",
            "herdman_",
        ]
        .iter()
        .find_map(|prefix| name.strip_prefix(prefix));
        if operation == Some("execute") || name == "execute" && execution.is_object() {
            self.execution(payload, execution);
        } else if operation == Some("skills") || payload["_meta"]["codevisorSkill"].is_object() {
            self.skill(payload);
        } else {
            return false;
        }
        true
    }

    fn execution(&mut self, payload: &Value, execution: &Value) {
        let failed = self.status == "failed" || execution["state"] == "failed";
        if !failed && self.status == "completed" {
            self.apps = crate::plugin::decode_apps(&execution["apps"]);
        }
        let description = payload["rawInput"]["description"]
            .as_str()
            .or_else(|| execution["description"].as_str())
            .and_then(|text| text.lines().find(|line| !line.is_empty()))
            .map(str::trim)
            .filter(|line| !line.is_empty());
        self.integration = Some(Integration::Workflow {
            named: description.is_some(),
            icon: Artwork::execution(execution, self.settled()).map(Box::new),
        });
        if !self.settled() {
            self.bot_step = crate::bot_history::Step::workflow(payload, description);
        }
        self.title = workflow_title(description, execution, failed, self.settled());
        for call in array(&execution["calls"]) {
            for file in array(&call["files"]) {
                self.add_file(file);
            }
        }
        let text = gateway_output(payload);
        if failed {
            let error = execution["error"]
                .as_str()
                .or_else(|| text.filter(|output| wrapper(output).is_none()))
                .unwrap_or_default();
            self.code("Error", error_detail(error), "");
        } else if let Some(text) = text {
            self.workflow_result(text);
        }
    }

    fn skill(&mut self, payload: &Value) {
        self.integration = Some(Integration::Skills);
        let skill = &payload["_meta"]["codevisorSkill"];
        let name = payload["rawInput"]["name"]
            .as_str()
            .or_else(|| skill["name"].as_str())
            .map(str::trim)
            .filter(|name| !name.is_empty());
        let failed = self.status == "failed" || skill["ok"] == false;
        self.title = match (name, failed, self.settled()) {
            (Some(name), true, _) => format!("Couldn’t read the {name} skill"),
            (Some(name), false, true) => format!("Read the {name} skill"),
            (Some(name), false, false) => format!("Reading the {name} skill…"),
            (None, true, _) => "Couldn’t list skills".into(),
            (None, false, true) => "Listed skills".into(),
            (None, false, false) => "Listing skills…".into(),
        };
        if let Some(text) = gateway_output(payload)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            self.code(if failed { "Error" } else { "Result" }, text.to_owned(), "");
        }
    }

    fn workflow_result(&mut self, text: &str) {
        if let Some(mut wrapper) = wrapper(text) {
            if let Some(result) = clean(wrapper["result"].take(), 0) {
                self.raw("Result", &result);
            }
        } else {
            self.code("Result", text.into(), "");
        }
    }
}

fn workflow_title(
    description: Option<&str>,
    execution: &Value,
    failed: bool,
    settled: bool,
) -> String {
    let Some(line) = description else {
        return if settled {
            "Ran an integration workflow"
        } else {
            "Running an integration workflow…"
        }
        .into();
    };
    if !settled
        && !failed
        && let Some(status) = execution["status"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty())
    {
        return status.into();
    }
    let mut title = abbreviated(line);
    if failed {
        title.push_str(" — failed");
        if let Some(error) = execution["error"].as_str().and_then(short_error) {
            title.push_str(": ");
            title.push_str(&abbreviated(error));
        }
    }
    title
}

fn abbreviated(line: &str) -> String {
    if line.chars().nth(80).is_some() {
        format!("{}…", line.chars().take(79).collect::<String>().trim_end())
    } else {
        line.to_owned()
    }
}

fn error_detail(error: &str) -> String {
    let detail = error
        .lines()
        .filter(|line| {
            !line
                .trim_start()
                .strip_prefix("at")
                .is_some_and(|frame| frame.starts_with(char::is_whitespace))
        })
        .collect::<Vec<_>>()
        .join("\n");
    let detail = detail.trim();
    if detail.is_empty() {
        "The workflow failed".into()
    } else {
        detail.to_owned()
    }
}

fn short_error(message: &str) -> Option<&str> {
    use regex::Regex;
    use std::sync::LazyLock;
    static LABELS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^(?:[A-Za-z]*Error:\s*)+").unwrap());
    static STACK: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\s+at\s+(?:<anonymous>|file:|node:|[\w$.]+\s*\()").unwrap());
    let mut line = message.lines().find(|line| !line.is_empty())?.trim();
    if let Some(prefix) = LABELS.find(line) {
        line = &line[prefix.end()..];
    }
    if let Some(frame) = STACK.find(line) {
        line = line[..frame.start()].trim_end();
    }
    (!line.is_empty()).then_some(line)
}

fn wrapper(text: &str) -> Option<Value> {
    let value = serde_json::from_str::<Value>(text).ok()?;
    (value.get("result").is_some() || value.get("logs").is_some()).then_some(value)
}

fn gateway_output(payload: &Value) -> Option<&str> {
    output_text(&payload["rawOutput"]).or_else(|| output_text(&payload["content"]))
}

fn output_text(value: &Value) -> Option<&str> {
    match value {
        Value::String(text) => Some(text),
        Value::Array(items) => items.iter().find_map(output_text),
        Value::Object(fields) => fields
            .get("text")
            .and_then(Value::as_str)
            .or_else(|| fields.get("content").and_then(output_text)),
        _ => None,
    }
}

fn clean(value: Value, depth: usize) -> Option<Value> {
    if depth >= 8 {
        return Some(value);
    }
    match value {
        Value::Null => None,
        Value::String(ref text) if text.trim_start().starts_with(['{', '[']) => {
            match serde_json::from_str(text) {
                Ok(parsed) => clean(parsed, depth + 1),
                Err(_) => Some(value),
            }
        }
        Value::Array(items) => Some(Value::Array(
            items
                .into_iter()
                .filter_map(|item| clean(item, depth + 1))
                .collect(),
        )),
        Value::Object(fields) => {
            if fields.get("fileId").is_some_and(Value::is_string) {
                return None;
            }
            let mut kept = serde_json::Map::new();
            for (key, value) in fields {
                let Some(value) = clean(value, depth + 1) else {
                    continue;
                };
                if key == "artifacts" && value.as_array().is_some_and(Vec::is_empty) {
                    continue;
                }
                kept.insert(key, value);
            }
            if kept.len() == 1 && kept.contains_key("value") {
                return kept.remove("value");
            }
            (!kept.is_empty()).then_some(Value::Object(kept))
        }
        other => Some(other),
    }
}

#[cfg(test)]
mod tests;
