use crate::{
    TranscriptPane,
    feed::Request,
    rows::{Kind, Line},
};
use gpui::{Context, ListOffset, Task};
use regex::Regex;
use std::{sync::LazyLock, time::Duration};

pub(crate) const PREFIX: &str = "codevisor-quote:";
const PAGE_LIMIT: usize = 20;

#[derive(Default)]
pub(crate) struct Reveal {
    pending: Option<(String, usize)>,
    pub highlighted: Option<String>,
    pub missing: bool,
    clear: Option<Task<()>>,
}

static TAG: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?s)<codevisor-quote((?: [a-z]+="[^"]*")*)>(.*?)</codevisor-quote>"#).unwrap()
});

fn attribute<'a>(header: &'a str, name: &str) -> Option<&'a str> {
    header
        .split_once(name)?
        .1
        .split_once('"')
        .map(|(value, _)| value)
}

fn parts<'a>(text: &'a str, mut append: impl FnMut(&'a str, Option<&'a str>)) {
    let mut start = 0;
    for m in TAG.captures_iter(text) {
        let header = m.get(1).unwrap().as_str();
        let Some(id) = attribute(header, " message=\"") else {
            continue;
        };
        if !matches!(attribute(header, " role=\""), Some("user" | "assistant")) {
            continue;
        }
        let tag = m.get(0).unwrap();
        append(&text[start..tag.start()], None);
        append(m.get(2).unwrap().as_str().trim_matches('\n'), Some(id));
        start = tag.end();
    }
    append(&text[start..], None);
}

pub(crate) fn readable(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    parts(text, |value, id| {
        if id.is_some() {
            output.push('“');
            output.push_str(value);
            output.push('”');
        } else {
            output.push_str(value)
        }
    });
    output
}

fn escape(output: &mut String, text: &str) {
    for ch in text.chars() {
        if ch == '\n' {
            output.push_str("  \n");
            continue;
        }
        if ch.is_ascii_punctuation() {
            output.push('\\');
        }
        output.push(ch);
    }
}

pub(crate) fn prompt(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    parts(text, |value, id| {
        let Some(id) = id else {
            escape(&mut output, value);
            return;
        };
        let words = value.split_whitespace().collect::<Vec<_>>().join(" ");
        let mut snippet = words.chars().take(80).collect::<String>();
        if snippet.len() < words.len() {
            snippet.push('…');
        }
        let id = id.replace("&quot;", "\"").replace("&amp;", "&");
        output.push_str("[“");
        escape(&mut output, &snippet);
        output.push_str("”](");
        output.push_str(PREFIX);
        output.push_str(&desktop_core::segment(&id));
        output.push(')');
    });
    output
}

fn locate(lines: &[Line], id: &str) -> Option<usize> {
    lines.iter().position(|line| {
        let Some(row) = line.message() else {
            return false;
        };
        let item = &row.turn.item;
        if row.kind == Kind::User {
            return item
                .message_id
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case(id))
                || item.id.eq_ignore_ascii_case(id);
        }
        if !item.id.eq_ignore_ascii_case(id) {
            return false;
        }
        match &row.kind {
            Kind::Block(key) => row
                .turn
                .response()
                .is_some_and(|(response, _)| response == key),
            Kind::Plan | Kind::Fragment(..) => true,
            _ => false,
        }
    })
}

impl TranscriptPane {
    pub(crate) fn reveal_quote(&mut self, value: &str, cx: &mut Context<Self>) {
        self.quote = Reveal {
            pending: Some((
                percent_encoding::percent_decode_str(value)
                    .decode_utf8_lossy()
                    .into_owned(),
                PAGE_LIMIT,
            )),
            ..Default::default()
        };
        self.continue_reveal(cx);
    }

    pub(crate) fn continue_reveal(&mut self, cx: &mut Context<Self>) {
        let Some((id, pages)) = self.quote.pending.take() else {
            return;
        };
        if let Some(item_ix) = locate(&self.rows, &id) {
            let height = self.list.viewport_bounds().size.height;
            self.list.scroll_to(ListOffset {
                item_ix,
                offset_in_item: -(height * 0.35),
            });
            self.quote.highlighted = Some(self.rows[item_ix].id().to_owned());
        } else if pages > 0
            && let Some(cursor) = &self.history.before
            && !self.errors.contains_key(&Request::Older(cursor.clone()))
        {
            self.quote.pending = Some((id, pages - 1));
            self.load(Request::Older(cursor.clone()), cx);
            return;
        } else {
            self.quote.missing = true;
        }
        self.quote.clear = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(Duration::from_secs(2)).await;
            let _ = weak.update(cx, |pane, cx| {
                pane.quote.highlighted = None;
                pane.quote.missing = false;
                cx.notify();
            });
        }));
        cx.notify();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn literal_prompt_and_quote_badges_do_not_interpret_user_markdown() {
        let text = r#"**literal** <codevisor-quote message="m" role="assistant">[x](url)</codevisor-quote>"#;
        assert_eq!(
            prompt(text),
            r#"\*\*literal\*\* [“\[x\]\(url\)”](codevisor-quote:m)"#
        );
        assert_eq!(readable(text), "**literal** “[x](url)”");
    }
}
