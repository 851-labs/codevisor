use crate::{attachment::language, markdown, pictures::Source};
use anyhow::Result;
use desktop_core::{Client, checked};
use gpui::SharedString;
use gpui_component::diff::{DiffFile, DiffParseOptions};
use reqwest::{Method, Response, StatusCode, header};
use std::sync::Arc;

const BYTE_LIMIT: usize = 64 * 1024;
const LINE_LIMIT: usize = 400;

#[derive(Clone)]
pub(crate) enum Excerpt {
    Code {
        source: SharedString,
        truncated: bool,
    },
    Patch {
        files: Arc<[DiffFile]>,
        lines: usize,
        truncated: bool,
    },
    Empty,
    Missing,
    Binary,
}

impl Excerpt {
    pub fn byte_cost(&self) -> usize {
        match self {
            Self::Code { source, .. } => source.len(),
            Self::Patch { .. } => BYTE_LIMIT,
            _ => 0,
        }
    }

    pub async fn load(client: &Client, id: &str, name: &str) -> Result<Self> {
        let response = client
            .request(Method::GET, &Source::File(id.to_owned()).url()?)?
            .header(header::RANGE, format!("bytes=0-{BYTE_LIMIT}"))
            .send()
            .await?;
        Self::from_response(response, name).await
    }

    async fn from_response(response: Response, name: &str) -> Result<Self> {
        match response.status() {
            StatusCode::NOT_FOUND => return Ok(Self::Missing),
            StatusCode::RANGE_NOT_SATISFIABLE
                if response
                    .headers()
                    .get(header::CONTENT_RANGE)
                    .is_some_and(|v| v == "bytes */0") =>
            {
                return Ok(Self::Empty);
            }
            _ => {}
        }
        let mut response = checked(response).await?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            let remaining = BYTE_LIMIT + 1 - bytes.len();
            bytes.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
            if bytes.len() > BYTE_LIMIT {
                break;
            }
        }
        Ok(Self::parse(&bytes, name))
    }

    fn parse(bytes: &[u8], name: &str) -> Self {
        if bytes.is_empty() {
            return Self::Empty;
        }
        let Some(text) = prefix(bytes) else {
            return Self::Binary;
        };
        let mut lines = text.lines();
        let excerpt = lines
            .by_ref()
            .take(LINE_LIMIT)
            .collect::<Vec<_>>()
            .join("\n");
        let truncated = bytes.len() > BYTE_LIMIT || lines.next().is_some();
        if language(name).eq_ignore_ascii_case("diff")
            && let Ok(files) =
                DiffFile::parse_with(&excerpt, DiffParseOptions::new().truncated_hunks(truncated))
            && !files.is_empty()
        {
            return Self::Patch {
                files: files.into(),
                lines: excerpt.lines().count(),
                truncated,
            };
        }
        Self::Code {
            source: markdown::fenced(&excerpt, language(name)),
            truncated,
        }
    }
}

fn prefix(bytes: &[u8]) -> Option<&str> {
    let cut = bytes.len() > BYTE_LIMIT;
    let bytes = &bytes[..bytes.len().min(BYTE_LIMIT)];
    if bytes.contains(&0) {
        return None;
    }
    if cut && let Some(end) = bytes.iter().rposition(|byte| *byte == b'\n') {
        return std::str::from_utf8(&bytes[..=end]).ok();
    }
    match std::str::from_utf8(bytes) {
        Ok(text) => Some(text),
        Err(error) if cut && error.error_len().is_none() => {
            std::str::from_utf8(&bytes[..error.valid_up_to()]).ok()
        }
        Err(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::tungstenite::http;

    #[test]
    fn patches_render_as_unified_diffs_with_a_plain_fallback_for_invalid_input() {
        let patch = b"--- a/src/lib.rs\n+++ b/src/lib.rs\n@@ -1,1 +1,2 @@\n-before\n+after\n+new\n";
        let Excerpt::Patch {
            files, truncated, ..
        } = Excerpt::parse(patch, "edit.patch")
        else {
            panic!()
        };
        assert!(!truncated);
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].additions(), 2);
        assert_eq!(files[0].deletions(), 1);
        assert!(matches!(
            Excerpt::parse(b"just text", "a.diff"),
            Excerpt::Code { .. }
        ));
        assert!(matches!(
            Excerpt::parse(patch, "a.md"),
            Excerpt::Code { .. }
        ));
        let long = format!(
            "--- a/file\n+++ b/file\n@@ -0,0 +1,401 @@\n{}",
            "+line\n".repeat(401)
        );
        let Excerpt::Patch {
            files, truncated, ..
        } = Excerpt::parse(long.as_bytes(), "file.diff")
        else {
            panic!()
        };
        assert!(truncated);
        assert_eq!(files[0].additions(), LINE_LIMIT - 3);
    }

    #[test]
    fn code_preview_preserves_blank_lines_and_shields_embedded_markdown() {
        let result = Excerpt::parse(b"one\r\n\r\ntwo\r\n~~~\n", "notes.rs");
        let Excerpt::Code { source, truncated } = result else {
            panic!()
        };
        assert!(!truncated);
        assert!(source.contains("rust\none\n\ntwo\n~~~\n"));
        for binary in [b"a\0b".as_slice(), b"\xff\xfe"] {
            assert!(matches!(Excerpt::parse(binary, "untyped"), Excerpt::Binary));
        }
    }

    #[test]
    fn cut_files_drop_partial_lines_or_an_incomplete_unicode_scalar() {
        let long = format!("one\ntwo\n{}", "x".repeat(BYTE_LIMIT));
        assert_eq!(prefix(long.as_bytes()), Some("one\ntwo\n"));
        let single = format!("a{}", "é".repeat(BYTE_LIMIT));
        assert_eq!(prefix(single.as_bytes()).unwrap().len(), BYTE_LIMIT - 1);
        assert_eq!(prefix(&[0xff; BYTE_LIMIT + 1]), None);
        let full = "x\n".repeat(LINE_LIMIT);
        for (text, expected) in [(full.clone(), false), (full + "omitted", true)] {
            let Excerpt::Code { source, truncated } = Excerpt::parse(text.as_bytes(), "a.txt")
            else {
                panic!()
            };
            assert_eq!(truncated, expected);
            assert_eq!(source.matches("x\n").count(), LINE_LIMIT);
            assert!(!source.contains("omitted"));
        }
    }

    #[tokio::test]
    async fn missing_and_empty_ranges_are_distinct_and_ignored_ranges_remain_bounded() {
        let response = |status, body: String| {
            http::Response::builder()
                .status(status)
                .header(header::CONTENT_RANGE, "bytes */0")
                .body(body)
                .unwrap()
                .into()
        };
        let empty = |status| Excerpt::from_response(response(status, String::new()), "file");
        assert!(matches!(empty(404).await, Ok(Excerpt::Missing)));
        assert!(matches!(empty(416).await, Ok(Excerpt::Empty)));
        let body = format!("start\n{}", "x".repeat(BYTE_LIMIT * 2));
        let result = Excerpt::from_response(response(200, body), "file")
            .await
            .unwrap();
        let Excerpt::Code { source, truncated } = result else {
            panic!()
        };
        assert!(truncated);
        assert!(source.contains("start"));
        assert!(!source.contains('x'));
    }
}
