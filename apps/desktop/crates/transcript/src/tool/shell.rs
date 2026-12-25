use super::{Part, Tool, array, content_value};
use serde::Deserialize;
use serde_json::Value;

const COMMAND: &str = "Command";

#[derive(Deserialize)]
struct ResultEnvelope {
    chunk_id: String,
    command: String,
    terminal_status: String,
    exit_code: i64,
    output: String,
}

impl ResultEnvelope {
    fn matched(payload: &Value) -> Option<Self> {
        let raw = payload["rawOutput"].as_str()?;
        if !raw.starts_with('{') || raw.len() > 1024 * 1024 {
            return None;
        }
        let command = payload["rawInput"]["command"].as_str()?;
        let exit = payload["exitCode"].as_i64()?;
        let result = serde_json::from_str::<Self>(raw).ok()?;
        (!result.chunk_id.is_empty()
            && !command.is_empty()
            && result.command == command
            && result.exit_code == exit
            && result.terminal_status == payload["status"]
            && matches!(result.terminal_status.as_str(), "completed" | "failed"))
        .then_some(result)
    }

    fn replaces(&self, text: &str) -> bool {
        self.terminal_status == "failed"
            && !self.output.trim().is_empty()
            && text == format!("process exited with status {}", self.exit_code)
    }
}

impl Tool {
    pub(super) fn shell(&mut self, payload: &Value) {
        let content = array(&payload["content"]);
        if let Some(command) = shell_command(&payload["rawInput"]) {
            self.code(COMMAND, command, "bash");
        } else if content.is_empty() {
            self.raw("Input", &payload["rawInput"]);
        }
        let envelope = if content.is_empty() || self.status == "failed" {
            ResultEnvelope::matched(payload)
        } else {
            None
        };
        let start = self.parts.len();
        let mut typed = false;
        for block in content {
            let value = content_value(block);
            if value["type"] == "text"
                && let Some(text) = value["text"].as_str()
            {
                typed = true;
                let text = text.trim_end_matches(['\r', '\n']);
                if !envelope.as_ref().is_some_and(|value| value.replaces(text)) {
                    self.code("Output", text.to_owned(), "");
                }
            } else {
                self.content(block);
            }
        }

        if let Some(result) = envelope {
            self.code(
                "Output",
                result.output.trim_end_matches(['\r', '\n']).to_owned(),
                "",
            );
            return;
        }
        if typed || self.parts.len() != start {
            return;
        }
        let output = &payload["rawOutput"];
        let stdout = output["output"].as_str().or(output["stdout"].as_str());
        if stdout.is_some() || output["stderr"].is_string() {
            if let Some(text) = stdout {
                self.code("Output", text.trim_end_matches(['\r', '\n']).to_owned(), "");
            }
            self.raw("Errors", &output["stderr"]);
        } else if output["type"] == "image" {
            self.image(output);
        } else {
            self.raw("Output", output);
        }
    }

    pub(crate) fn silent_command(&self) -> bool {
        self.kind == "execute"
            && self.settled()
            && self.deferred.is_none()
            && matches!(self.parts.as_slice(), [Part::Code(code)] if code.label == COMMAND)
    }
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
