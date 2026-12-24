use crate::{api::Attachment, output::Output, plugin::PluginApp};
use serde_json::Value;
use similar::{ChangeTag, TextDiff};
use std::sync::Arc;

#[derive(Debug)]
pub(crate) struct Tool {
    pub id: String,
    pub task_id: Option<String>,
    pub has_input: bool,
    pub continues: bool,
    pub prompt: Option<Arc<str>>,
    pub message: Option<Arc<str>>,
    pub title: String,
    pub integration: Option<crate::workflow::Integration>,
    pub kind: String,
    pub status: String,
    pub bot_step: Option<crate::bot_history::Step>,
    pub exit_code: Option<i64>,
    pub added: u64,
    pub removed: u64,
    pub parts: Vec<Part>,
    pub apps: Vec<PluginApp>,
    pub generated: Option<Attachment>,
    pub deferred: Option<Arc<Value>>,
}

#[derive(Debug)]
pub(crate) enum Part {
    Code(Output),
    Source { label: String, uri: String },
    File(String),
    Image(Arc<str>),
    Attachment(Attachment),
}

impl Tool {
    pub fn new(payload: &Value) -> Self {
        let kind = string(payload, "kind");
        let title = payload["title"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(if kind.is_empty() { "Tool" } else { &kind });
        let title = if matches!(kind.as_str(), "agent" | "subagent") {
            payload["rawInput"]["description"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| title.strip_prefix("Agent: ").unwrap_or(title))
        } else {
            title
        };
        let mut tool = Self {
            id: string(payload, "toolCallId"),
            task_id: payload["_meta"]["codevisorSubagent"]["taskId"]
                .as_str()
                .filter(|id| !id.trim().is_empty())
                .map(str::to_owned),
            has_input: !payload["rawInput"].is_null(),
            continues: payload["_meta"]["codevisorSubagent"]["continues"] == true,
            prompt: payload["rawInput"]["prompt"].as_str().map(Arc::from),
            message: payload["rawInput"]["message"].as_str().map(Arc::from),
            title: title.to_owned(),
            integration: None,
            kind,
            status: string(payload, "status"),
            bot_step: None,
            exit_code: payload["exitCode"].as_i64(),
            added: 0,
            removed: 0,
            deferred: payload
                .get("detailResource")
                .filter(|v| !v.is_null())
                .map(|_| Arc::new(payload.clone())),
            parts: Vec::new(),
            apps: Vec::new(),
            generated: generated_image(payload),
        };
        for location in array(&payload["locations"]) {
            if let Some(path) = location["path"].as_str() {
                tool.parts.push(Part::File(path.to_owned()));
            }
        }
        if !tool.workflow(payload) && !tool.read_file(payload) {
            tool.details(payload);
        }
        if payload["parentToolCallId"].is_string()
            && let Some(image) = tool.generated.take()
        {
            tool.add_attachment(image);
        }
        for image in array(&payload["toolImages"]) {
            tool.add_file(image);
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

    pub(super) fn add_file(&mut self, value: &Value) {
        if let Some(file) = Attachment::captured(value) {
            self.add_attachment(file);
        }
    }

    fn add_attachment(&mut self, file: Attachment) {
        if !self
            .parts
            .iter()
            .any(|part| matches!(part,Part::Attachment(existing) if existing.file_id==file.file_id))
        {
            self.parts.push(Part::Attachment(file));
        }
    }

    fn details(&mut self, payload: &Value) {
        let input = &payload["rawInput"];
        let output = &payload["rawOutput"];
        let content = array(&payload["content"]);
        if self.kind == "execute"
            && let Some(command) = shell_command(input)
        {
            self.code("Shell", format!("$ {command}"), "bash");
        } else if content.is_empty() {
            self.raw("Input", input);
        }
        let start = self.parts.len();
        for block in content {
            self.content(block);
        }
        if self.parts.len() != start || self.generated.is_some() {
            return;
        }
        if self.kind == "execute"
            && let Some(text) = output["output"].as_str().or(output["stdout"].as_str())
        {
            self.code("Output", text.to_owned(), "");
            self.raw("Errors", &output["stderr"]);
        } else if output["type"] == "image" {
            self.image(output);
        } else {
            self.raw("Output", output);
        }
    }

    fn image(&mut self, value: &Value) {
        if let Some(file) = value.get("attachment") {
            self.add_file(file);
            return;
        }
        let source = &value["source"];
        let (mime, data) = if source["type"] == "base64" {
            (&source["media_type"], &source["data"])
        } else {
            (&value["mimeType"], &value["data"])
        };
        if let (Some(mime), Some(data)) = (mime.as_str(), data.as_str())
            && mime.starts_with("image/")
            && !data.is_empty()
        {
            self.parts
                .push(Part::Image(format!("data:{mime};base64,{data}").into()));
        }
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
            "image" => self.image(value),
            "resource" => self.raw("Resource", &value["resource"]),
            _ => self.code("Output", string(value, "text"), ""),
        }
    }

    pub(super) fn raw(&mut self, label: &str, value: &Value) {
        if value.is_null() {
            return;
        }
        if let Some(s) = value.as_str() {
            self.code(label, s.to_owned(), "");
        } else if let Ok(s) = serde_json::to_string_pretty(value) {
            self.code(label, s, "json");
        }
    }

    pub(super) fn code(&mut self, label: &str, text: String, language: &str) {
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

    pub fn is_agent(&self, has_children: bool) -> bool {
        has_children || matches!(self.kind.as_str(), "agent" | "subagent")
    }

    pub fn deferred_field(&self, name: &str) -> bool {
        self.deferred
            .as_ref()
            .and_then(|p| p["detailResource"]["fields"].as_array())
            .is_some_and(|fields| fields.iter().any(|field| field["name"] == name))
    }

    pub fn agent_candidate(&self) -> bool {
        self.is_agent(false) || self.task_id.is_some() || self.deferred_field("_meta")
    }

    pub fn is_header(&self) -> bool {
        !self.has_input
            && self.task_id.is_none()
            && self.parts.is_empty()
            && self.generated.is_none()
            && self.apps.is_empty()
    }
}

fn generated_image(payload: &Value) -> Option<Attachment> {
    if payload["kind"] != "image_generation" || payload["status"] != "completed" {
        return None;
    }
    let mut image = Attachment::captured(&payload["rawOutput"]["attachment"])?;
    image.kind = "image".into();
    Some(image)
}

fn shell_command(input: &Value) -> Option<String> {
    let command = input
        .get("command")
        .or_else(|| input.get("cmd"))
        .unwrap_or(input);
    let text = if let Some(value) = command.as_str() {
        unwrap_script(value.trim())
    } else {
        let args = command
            .as_array()?
            .iter()
            .map(Value::as_str)
            .collect::<Option<Vec<_>>>()?;
        match args.as_slice() {
            [shell, flag, script] if shell_invocation(shell, flag) => script.to_string(),
            _ => args.join(" "),
        }
    };
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_owned())
}

fn shell_invocation(shell: &str, flag: &str) -> bool {
    matches!(
        shell.rsplit('/').next(),
        Some("bash" | "sh" | "zsh" | "fish" | "dash")
    ) && matches!(flag, "-c" | "-cl" | "-lc")
}

fn unwrap_script(text: &str) -> String {
    let Some((shell, rest)) = text.split_once(char::is_whitespace) else {
        return text.into();
    };
    let Some((flag, body)) = rest.trim_start().split_once(char::is_whitespace) else {
        return text.into();
    };
    if !shell_invocation(shell, flag) {
        return text.into();
    }
    let body = body.trim_start();
    if let Some(inner) = body.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')) {
        let single = r"'\''";
        let double = r#"'"'"'"#;
        if !inner.replace(single, "").replace(double, "").contains('\'') {
            return inner.replace(single, "'").replace(double, "'");
        }
    }
    if let Some(inner) = body.strip_prefix('"').and_then(|s| s.strip_suffix('"')) {
        let mut decoded = String::new();
        let mut chars = inner.chars();
        while let Some(c) = chars.next() {
            match c {
                '"' => return text.into(),
                '\\' => {
                    let Some(next) = chars.next() else {
                        return text.into();
                    };
                    if !matches!(next, '"' | '\\' | '$' | '`') {
                        decoded.push('\\');
                    }
                    decoded.push(next);
                }
                _ => decoded.push(c),
            }
        }
        return decoded;
    }
    text.into()
}

pub(super) fn array(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

pub(crate) fn string(value: &Value, key: &str) -> String {
    value[key].as_str().unwrap_or_default().to_owned()
}
