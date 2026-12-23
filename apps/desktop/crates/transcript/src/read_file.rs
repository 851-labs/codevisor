use crate::{
    api::Attachment,
    tool::{Part, Tool, array},
};
use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;

impl Tool {
    pub(super) fn read_file(&mut self, payload: &Value) -> bool {
        if self.kind != "read" || self.status == "failed" {
            return false;
        }
        let input = &payload["rawInput"];
        let Some(path) = ["file_path", "filePath", "path"]
            .iter()
            .find_map(|key| input[key].as_str())
            .or_else(|| payload["locations"][0]["path"].as_str())
            .filter(|path| !path.is_empty())
        else {
            return false;
        };

        let output = &payload["rawOutput"];
        if let Some(file) = capture(output) {
            self.parts.push(Part::Attachment(file));
            return true;
        }
        if self.status != "completed" {
            return false;
        }
        let blocks = array(&payload["content"]);
        if blocks
            .iter()
            .any(|part| part["content"]["type"] != "text" && part["type"] != "text")
        {
            return false;
        }
        let Some(text) = text_blocks(blocks)
            .or_else(|| text_blocks(array(output)))
            .or_else(|| {
                output
                    .as_str()
                    .or(output["output"].as_str())
                    .map(str::to_owned)
            })
        else {
            return false;
        };

        if !self
            .parts
            .iter()
            .any(|part| matches!(part,Part::File(p) if p == path))
        {
            self.parts.push(Part::File(path.to_owned()));
        }
        self.code(
            "Output",
            file_text(&text),
            crate::attachment::language(path),
        );
        true
    }
}

fn text_blocks(blocks: &[Value]) -> Option<String> {
    let lines = blocks
        .iter()
        .map(|part| part.get("content").unwrap_or(part))
        .filter(|part| part["type"] == "text")
        .filter_map(|part| part["text"].as_str())
        .collect::<Vec<_>>();
    (!lines.is_empty()).then(|| lines.join("\n"))
}

fn capture(value: &Value) -> Option<Attachment> {
    match value {
        Value::Object(fields) => fields
            .get("attachment")
            .and_then(Attachment::captured)
            .or_else(|| fields.values().find_map(capture)),
        Value::Array(items) => items.iter().find_map(capture),
        _ => None,
    }
}

fn file_text(source: &str) -> String {
    static REMINDER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?s)\n*<system-reminder>.*?</system-reminder>\s*").unwrap());
    static FOOTER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"\n*\((?:End of file|Showing lines|Output capped)[^\n]*\)\s*$").unwrap()
    });
    static NUMBERS: LazyLock<[Regex; 3]> = LazyLock::new(|| {
        [r"^\s*\d+\t", r"^\s*\d+→", r"^\d+: "].map(|pattern| Regex::new(pattern).unwrap())
    });
    let source = REMINDER.replace_all(source, "");
    let text = match source
        .split_once("<content>\n")
        .and_then(|(_, body)| body.rsplit_once("</content>"))
    {
        Some((body, _)) => FOOTER.replace(body, ""),
        None => source,
    };
    let text = text.strip_suffix('\n').unwrap_or(&text);
    for prefix in NUMBERS.iter() {
        if text
            .split('\n')
            .filter(|s| !s.is_empty())
            .all(|s| prefix.is_match(s))
        {
            return text
                .split('\n')
                .map(|s| prefix.replace(s, ""))
                .collect::<Vec<_>>()
                .join("\n");
        }
    }
    text.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn reads_use_captured_media_or_clean_numbered_source() {
        let mut payload = json!({"kind":"read","status":"completed","rawInput":{"file_path":"a.png"},
            "rawOutput":{"files":[{"attachment":{"fileId":"shot","mimeType":"image/png","name":"a.png"}}]}});
        assert!(
            matches!(Tool::new(&payload).parts.as_slice(),[Part::Attachment(file)] if file.file_id=="shot")
        );
        payload["rawInput"]["file_path"] = "a.rs".into();
        payload["rawOutput"] = json!({"output":"<content>\n1: fn main() {\n2:     work();\n3: }\n(End of file)\n</content>\n<system-reminder>omit</system-reminder>"});
        assert!(
            matches!(Tool::new(&payload).parts.as_slice(),[Part::File(_), Part::Code(output)] if output.text=="fn main() {\n    work();\n}")
        );
        payload["rawOutput"] = "1: literal\nother".into();
        assert!(
            matches!(Tool::new(&payload).parts.last(),Some(Part::Code(output)) if output.text=="1: literal\nother")
        );
    }
}
