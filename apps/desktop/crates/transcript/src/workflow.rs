use crate::tool::{Tool, array};
use serde_json::Value;

impl Tool {
    pub(super) fn workflow(&mut self, payload: &Value) -> bool {
        let execution = &payload["_meta"]["codevisorExecution"];
        let name = self.title.trim().to_ascii_lowercase();
        let gateway = [
            "mcp__codevisor__",
            "codevisor__",
            "codevisor.",
            "codevisor_",
            "mcp__herdman__",
            "herdman.",
            "herdman_",
        ]
        .iter()
        .any(|prefix| name.strip_prefix(prefix) == Some("execute"));
        if !gateway && !(name == "execute" && execution.is_object()) {
            return false;
        }

        let failed = self.status == "failed" || execution["state"] == "failed";
        if !failed && self.status == "completed" {
            self.apps = crate::plugin::decode_apps(&execution["apps"]);
        }
        let description = payload["rawInput"]["description"]
            .as_str()
            .or_else(|| execution["description"].as_str());
        if !self.settled() {
            self.bot_step = crate::bot_history::Step::workflow(payload, description);
        }
        self.title = workflow_title(description, execution, failed, self.settled());
        for call in array(&execution["calls"]) {
            for file in array(&call["files"]) {
                self.add_file(file);
            }
        }
        let text = output_text(&payload["rawOutput"]).or_else(|| output_text(&payload["content"]));
        if failed {
            let error = execution["error"].as_str().or(text).unwrap_or_default();
            let detail = error
                .lines()
                .filter(|line| !line.trim_start().starts_with("at "))
                .collect::<Vec<_>>()
                .join("\n");
            let detail = detail.trim();
            let message = if detail.is_empty() {
                "The workflow failed"
            } else {
                detail
            };
            self.code("Error", message.to_owned(), "");
        } else if let Some(text) = text {
            self.workflow_result(text);
        }
        true
    }

    fn workflow_result(&mut self, text: &str) {
        if let Ok(mut wrapper) = serde_json::from_str::<Value>(text)
            && (wrapper.get("result").is_some() || wrapper.get("logs").is_some())
        {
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
    let Some(line) = description
        .and_then(|s| s.lines().next())
        .map(str::trim)
        .filter(|line| !line.is_empty())
    else {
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
    let mut title = if line.chars().count() > 80 {
        format!("{}…", line.chars().take(79).collect::<String>().trim_end())
    } else {
        line.to_owned()
    };
    if failed {
        title.push_str(" — failed");
        if let Some(error) = execution["error"]
            .as_str()
            .and_then(|s| s.lines().next())
            .map(|s| s.trim_start_matches("Error:").trim())
            .filter(|s| !s.is_empty())
        {
            title.push_str(": ");
            title.extend(error.chars().take(100));
        }
    }
    title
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
mod tests {
    use super::*;
    use crate::tool::Part;
    use serde_json::json;

    #[test]
    fn workflow_errors_keep_user_details_without_script_frames_and_plain_shell_is_unchanged() {
        let mut payload = json!({"title":"execute","kind":"other","status":"failed","rawInput":{"description":"Load data\nignored"},"_meta":{"codevisorExecution":{"state":"failed","error":"Error: offline\nplease retry\n  at helper (file.js:1)"}}});
        let workflow = Tool::new(&payload);
        assert_eq!(workflow.title, "Load data — failed: offline");
        assert!(
            matches!(&workflow.parts[..],[Part::Code(result)] if result.text=="Error: offline\nplease retry")
        );
        payload["title"] = "Bash".into();
        assert_eq!(Tool::new(&payload).title, "Bash");
    }
}
