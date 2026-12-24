use super::{single_tag, tags};
use desktop_media::clipboard;
use gpui::{App, ClipboardEntry, ClipboardItem, ClipboardString, Global};
use serde::{Deserialize, Serialize};
use std::ops::Range;

#[derive(Clone, Default)]
pub struct QuotedPrompt {
    pub(crate) text: String,
    quotes: Vec<Span>,
}

#[derive(Clone)]
struct Span {
    range: Range<usize>,
    markup: String,
}

#[derive(PartialEq, Eq)]
struct CopyStamp {
    generation: u64,
    metadata: u64,
}

impl Global for CopyStamp {}

impl CopyStamp {
    fn new(item: &ClipboardItem, generation: u64) -> Option<Self> {
        let [ClipboardEntry::String(entry)] = item.entries() else {
            return None;
        };
        Some(Self {
            generation,
            metadata: ClipboardString::text_hash(entry.metadata.as_deref()?),
        })
    }

    fn matches(&self, item: &ClipboardItem, generation: u64) -> bool {
        self.generation == generation && Self::new(item, generation).as_ref() == Some(self)
    }
}

#[derive(Serialize, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum Metadata {
    Linked {
        codevisor_quoted_prompt: String,
        codevisor_quote_ranges: Vec<Range<usize>>,
    },
    Legacy {
        codevisor_quoted_prompt: String,
    },
}

impl QuotedPrompt {
    pub(crate) fn plain(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            quotes: Vec::new(),
        }
    }

    pub fn from_prompt(source: &str) -> Self {
        let mut prompt = Self::default();
        let mut cursor = 0;
        for tag in tags(source) {
            prompt.push_str(&source[cursor..tag.range.start]);
            cursor = tag.range.end;
            prompt.push_tag(&source[tag.range], tag.text);
        }
        prompt.push_str(&source[cursor..]);
        prompt
    }

    pub fn push_str(&mut self, text: &str) {
        self.text.push_str(text);
    }

    pub fn push_quote(&mut self, markup: &str) -> Option<()> {
        self.push_tag(markup, Self::quote_body(markup)?);
        Some(())
    }

    pub fn quote_body(markup: &str) -> Option<&str> {
        Some(single_tag(markup)?.text)
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn has_quotes(&self) -> bool {
        !self.quotes.is_empty()
    }

    pub fn parts(&self, mut visit: impl FnMut(&str, Option<&str>)) {
        let mut cursor = 0;
        for span in &self.quotes {
            visit(&self.text[cursor..span.range.start], None);
            let body = span.range.start + '“'.len_utf8()..span.range.end - '”'.len_utf8();
            visit(&self.text[body], Some(&span.markup));
            cursor = span.range.end;
        }
        visit(&self.text[cursor..], None);
    }

    pub fn clipboard_item(&self) -> ClipboardItem {
        if !self.has_quotes() {
            return ClipboardItem::new_string(self.text.clone());
        }
        let mut source = String::with_capacity(self.text.len());
        let mut ranges = Vec::with_capacity(self.quotes.len());
        self.parts(|text, markup| {
            if let Some(markup) = markup {
                let start = source.len();
                source.push_str(markup);
                ranges.push(start..source.len());
            } else {
                source.push_str(text);
            }
        });
        ClipboardItem::new_string_with_json_metadata(
            self.text.clone(),
            Metadata::Linked {
                codevisor_quoted_prompt: source,
                codevisor_quote_ranges: ranges,
            },
        )
    }

    pub fn from_clipboard(item: &ClipboardItem) -> Option<Self> {
        let [ClipboardEntry::String(entry)] = item.entries() else {
            return None;
        };
        if !entry.metadata.as_deref()?.trim_start().starts_with('{') {
            return None;
        }
        let prompt = match entry.metadata_json()? {
            Metadata::Linked {
                codevisor_quoted_prompt,
                codevisor_quote_ranges,
            } => Self::from_ranges(&codevisor_quoted_prompt, &codevisor_quote_ranges)?,
            Metadata::Legacy {
                codevisor_quoted_prompt,
            } => Self::from_prompt(&codevisor_quoted_prompt),
        };
        let plain = entry.text().as_str();
        let matches = prompt.text == plain
            || (prompt.text.contains("\r\n") && prompt.text.replace("\r\n", "\n") == plain);
        (prompt.has_quotes() && matches).then_some(prompt)
    }

    pub fn copy(&self, cx: &mut App) {
        let item = self.clipboard_item();
        Self::invalidate_pending_copy(cx);
        if let Some(stamp) = CopyStamp::new(&item, clipboard::generation(cx)) {
            cx.set_global(stamp);
        }
        cx.write_to_clipboard(item);
    }

    pub fn invalidate_pending_copy(cx: &mut App) {
        clipboard::invalidate(cx);
    }

    pub fn is_current(item: &ClipboardItem, cx: &App) -> bool {
        let generation = clipboard::generation(cx);
        cx.try_global::<CopyStamp>()
            .map_or(generation == 0, |stamp| stamp.matches(item, generation))
    }

    pub(crate) fn append(&mut self, other: Self) {
        let offset = self.text.len();
        self.push_str(&other.text);
        self.quotes.extend(other.quotes.into_iter().map(|mut span| {
            span.range = offset + span.range.start..offset + span.range.end;
            span
        }));
    }

    pub fn from_ranges(source: &str, ranges: &[Range<usize>]) -> Option<Self> {
        let mut prompt = Self::default();
        let mut cursor = 0;
        for range in ranges {
            prompt.push_str(source.get(cursor..range.start)?);
            cursor = range.end;
            prompt.push_quote(source.get(range.clone())?)?;
        }
        prompt.push_str(source.get(cursor..)?);
        Some(prompt)
    }

    fn push_tag(&mut self, markup: &str, body: &str) {
        let start = self.text.len();
        self.text.push('“');
        self.push_str(body);
        self.text.push('”');
        self.quotes.push(Span {
            range: start..self.text.len(),
            markup: markup.to_owned(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn newer_copies_supersede_older_links_even_when_the_visible_text_is_identical() {
        let first = QuotedPrompt::from_prompt(
            r#"<codevisor-quote role="user" message="one">same</codevisor-quote>"#,
        )
        .clipboard_item();
        let latest = QuotedPrompt::from_prompt(
            r#"<codevisor-quote role="user" message="two">same</codevisor-quote>"#,
        )
        .clipboard_item();
        let stamp = CopyStamp::new(&latest, 4).unwrap();
        assert!(stamp.matches(&latest, 4));
        assert!(!stamp.matches(&first, 4));
        assert!(!stamp.matches(&latest, 5));
        assert!(!stamp.matches(&ClipboardItem::new_string("“same”".into()), 4));
    }

    #[test]
    fn invalid_ranges_never_fall_back_to_reparsing_the_entire_clipboard_prompt() {
        let tag = r#"<codevisor-quote role="assistant" message="m">passage</codevisor-quote>"#;
        let source = format!("🦐{tag}");
        let range = "🦐".len()..source.len();
        let item = |ranges| {
            ClipboardItem::new_string_with_json_metadata(
                "🦐“passage”".into(),
                json!({"codevisor_quoted_prompt": source, "codevisor_quote_ranges": ranges}),
            )
        };
        assert!(QuotedPrompt::from_clipboard(&item(json!([range]))).is_some());
        for ranges in [
            json!(null),
            json!([]),
            json!([range, range]),
            json!([{"start":1, "end":source.len()}]),
            json!([{"start":source.len(), "end":0}]),
            json!([{"start":range.start, "end":usize::MAX}]),
            json!([{"start":range.start, "end":source.len() - 1}]),
        ] {
            assert!(QuotedPrompt::from_clipboard(&item(ranges)).is_none());
        }
    }

    #[test]
    fn malformed_headers_and_nested_tags_cannot_hide_metadata_behind_readable_text() {
        for header in [
            r#"role="user" message="one" message="two""#,
            r#"role="assistant" role="user" message="m""#,
            r#"role="user" message="  ""#,
            r#"role="user" message="m" extra="payload""#,
            "role=\"user\" message=\"m\nextra\"",
            r#"role="user"message="m""#,
        ] {
            let source = format!("<codevisor-quote {header}>body</codevisor-quote>");
            let item = ClipboardItem::new_string_with_json_metadata(
                "“body”".into(),
                json!({"codevisor_quoted_prompt": source}),
            );
            assert!(QuotedPrompt::from_clipboard(&item).is_none());
        }
        let nested = r#"<codevisor-quote role="user" message="m"><codevisor-quote role="assistant" message="a">body</codevisor-quote></codevisor-quote>"#;
        assert_eq!(QuotedPrompt::from_prompt(nested).text, nested);
    }
}
