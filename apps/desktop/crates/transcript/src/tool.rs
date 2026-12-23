use crate::output::Output;
use serde_json::Value;
use similar::{ChangeTag, TextDiff};
use std::sync::Arc;

#[derive(Debug)]
pub(crate) struct Tool {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub status: String,
    pub exit_code: Option<i64>,
    pub added: u64,
    pub removed: u64,
    pub parts: Vec<Part>,
    pub deferred: Option<Arc<Value>>,
}

#[derive(Debug)]
pub(crate) enum Part {
    Code(Output),
    Source { label: String, uri: String },
    File(String),
    Image(String),
}

impl Tool {
    pub fn new(payload: &Value) -> Self {
        let input = &payload["rawInput"];
        let output = &payload["rawOutput"];
        let kind = string(payload, "kind");
        let title = payload["title"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or(if kind.is_empty() { "Tool" } else { &kind })
            .to_owned();
        let mut tool = Self {
            id: string(payload, "toolCallId"),
            title,
            kind,
            status: string(payload, "status"),
            exit_code: payload["exitCode"].as_i64(),
            added: 0,
            removed: 0,
            deferred: payload
                .get("detailResource")
                .filter(|v| !v.is_null())
                .map(|_| Arc::new(payload.clone())),
            parts: Vec::new(),
        };
        for location in array(&payload["locations"]) {
            if let Some(path) = location["path"].as_str() {
                tool.parts.push(Part::File(path.to_owned()));
            }
        }
        if tool.kind == "execute" {
            let command = input["command"]
                .as_str()
                .or(input["cmd"].as_str())
                .or(input.as_str());
            if let Some(command) = command {
                tool.code("Shell", format!("$ {command}"), "bash");
            } else {
                tool.raw("Input", input);
            }
        } else {
            tool.raw("Input", input);
        }
        if tool.kind == "execute"
            && let Some(text) = output["output"].as_str().or(output["stdout"].as_str())
        {
            tool.code("Output", text.to_owned(), "");
            tool.raw("Errors", &output["stderr"]);
        } else {
            tool.raw("Output", output);
        }
        for block in array(&payload["content"]) {
            tool.content(block);
        }
        if let Some(stats) = payload["diffStats"]
            .as_array()
            .filter(|stats| !stats.is_empty())
        {
            tool.added = stats.iter().filter_map(|s| s["added"].as_u64()).sum();
            tool.removed = stats.iter().filter_map(|s| s["removed"].as_u64()).sum();
            for stat in stats {
                if let Some(path) = stat["path"].as_str()
                    && !tool
                        .parts
                        .iter()
                        .any(|p| matches!(p,Part::File(s) if s==path))
                {
                    tool.parts.push(Part::File(path.to_owned()));
                }
            }
        }
        tool
    }

    fn content(&mut self, block: &Value) {
        let value = block
            .get("content")
            .filter(|c| c.is_object())
            .unwrap_or(block);
        match value["type"].as_str().unwrap_or_default() {
            "resource_link" | "resourceLink" => {
                if let Some(uri) = value["uri"].as_str() {
                    let label = value["title"]
                        .as_str()
                        .or(value["name"].as_str())
                        .unwrap_or(uri);
                    self.parts.push(Part::Source {
                        label: label.to_owned(),
                        uri: uri.to_owned(),
                    });
                }
            }
            "diff" => {
                let old = value["oldText"].as_str().unwrap_or_default();
                let new = value["newText"].as_str().unwrap_or_default();
                let path = string(value, "path");
                self.parts
                    .retain(|p| !matches!(p,Part::File(s) if *s==path));
                self.parts.push(Part::File(path));
                if old.len() + new.len() > 512 * 1024 {
                    self.code("Before", old.to_owned(), "");
                    self.code("After", new.to_owned(), "");
                    return;
                }
                let diff = TextDiff::configure()
                    .algorithm(similar::Algorithm::Patience)
                    .diff_lines(old, new);
                for change in diff.iter_all_changes() {
                    match change.tag() {
                        ChangeTag::Insert => self.added += 1,
                        ChangeTag::Delete => self.removed += 1,
                        _ => {}
                    }
                }
                self.code(
                    "Changes",
                    diff.unified_diff().context_radius(3).to_string(),
                    "diff",
                );
            }
            "terminal" => self.code("Terminal", string(value, "terminalId"), ""),
            "image" => {
                if let (Some(mime), Some(data)) =
                    (value["mimeType"].as_str(), value["data"].as_str())
                {
                    self.parts
                        .push(Part::Image(format!("data:{mime};base64,{data}")));
                }
            }
            "resource" => self.raw("Resource", &value["resource"]),
            _ => self.code("Output", string(value, "text"), ""),
        }
    }

    fn raw(&mut self, label: &str, value: &Value) {
        if value.is_null() {
            return;
        }
        if let Some(s) = value.as_str() {
            self.code(label, s.to_owned(), "");
        } else if let Ok(s) = serde_json::to_string_pretty(value) {
            self.code(label, s, "json");
        }
    }

    fn code(&mut self, label: &str, text: String, language: &str) {
        if text.is_empty()
            || self
                .parts
                .iter()
                .any(|p| matches!(p,Part::Code(other) if other.text.as_ref()==text))
        {
            return;
        }
        self.parts
            .push(Part::Code(Output::new(label, text, language)));
    }

    pub fn settled(&self) -> bool {
        matches!(self.status.as_str(), "completed" | "failed" | "cancelled")
    }
}

fn array(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

pub(crate) fn string(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().to_owned()
}
