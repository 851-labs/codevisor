mod locator;
mod work;

use crate::{
    TranscriptPane,
    feed::Request,
    rows::{Kind, Line, Row},
};
use gpui::{Context, ListOffset, Task};
use gpui_component::text::RenderedText;
use locator::{Document, Highlight};
use regex::Regex;
use std::{ops::Range, sync::LazyLock, time::Duration};

pub(crate) const PREFIX: &str = "codevisor-quote:";
const PAGE_LIMIT: usize = 20;
const ROW_LIMIT: usize = 64;

struct Quote {
    message: String,
    role: String,
    text: String,
}

struct Tag<'a> {
    range: Range<usize>,
    message: &'a str,
    role: &'a str,
    text: &'a str,
}

#[derive(Default)]
pub(crate) struct Reveal {
    pending: Option<Quote>,
    pages: usize,
    waiting: Option<Request>,
    details: crate::reveal::DetailSearch,
    parsing: Option<String>,
    highlights: Vec<Highlight>,
    scroll: bool,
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

fn tags(text: &str) -> impl Iterator<Item = Tag<'_>> {
    TAG.captures_iter(text).filter_map(|capture| {
        let header = capture.get(1)?.as_str();
        let message = attribute(header, " message=\"")?;
        let role = attribute(header, " role=\"")?;
        if message.is_empty() || !matches!(role, "user" | "assistant") {
            return None;
        }
        Some(Tag {
            range: capture.get(0)?.range(),
            message,
            role,
            text: capture.get(2)?.as_str().trim_matches('\n'),
        })
    })
}

fn parts<'a>(text: &'a str, mut append: impl FnMut(&'a str, Option<usize>)) {
    let mut start = 0;
    for (index, tag) in tags(text).enumerate() {
        append(&text[start..tag.range.start], None);
        append(tag.text, Some(index));
        start = tag.range.end;
    }
    append(&text[start..], None);
}

pub(crate) fn linked_markup<'a>(text: &'a str, link: &str) -> Option<&'a str> {
    let index = link.strip_prefix(PREFIX)?.parse().ok()?;
    text.get(tags(text).nth(index)?.range)
}

pub(crate) fn readable(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    parts(text, |value, index| {
        if index.is_some() {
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
    parts(text, |value, index| {
        let Some(index) = index else {
            escape(&mut output, value);
            return;
        };
        let words = value.split_whitespace().collect::<Vec<_>>().join(" ");
        let mut snippet = words.chars().take(80).collect::<String>();
        if snippet.len() < words.len() {
            snippet.push('…');
        }
        output.push_str("[“");
        escape(&mut output, &snippet);
        output.push_str("”](");
        output.push_str(PREFIX);
        output.push_str(&index.to_string());
        output.push(')');
    });
    output
}

impl Quote {
    fn parse(markup: &str) -> Option<Self> {
        let markup = markup.trim();
        let tag = tags(markup).next()?;
        if tag.range != (0..markup.len()) || tag.text.trim().is_empty() {
            return None;
        }
        Some(Self {
            message: tag.message.replace("&quot;", "\"").replace("&amp;", "&"),
            role: tag.role.to_owned(),
            text: tag.text.to_owned(),
        })
    }

    fn owns(&self, turn: &crate::model::Turn) -> bool {
        let item = &turn.item;
        if item.role != self.role || turn.is_marker() || item.origin.as_deref() == Some("event") {
            return false;
        }
        item.id.eq_ignore_ascii_case(&self.message)
            || item.role == "user"
                && item
                    .message_id
                    .as_deref()
                    .is_some_and(|id| id.eq_ignore_ascii_case(&self.message))
    }

    fn source_range(&self, row: &Row, rendered: &RenderedText) -> Option<Highlight> {
        let text = rendered.as_str();
        let whole = match row.kind {
            Kind::User => readable(&row.turn.item.text).trim_matches('\n') == self.text,
            Kind::Fragment(..) => row
                .turn
                .response()
                .is_some_and(|(_, response)| response.text.trim_matches('\n') == self.text),
            _ => false,
        };
        let range = if whole {
            0..text.trim_end_matches('\n').len()
        } else if row.kind != Kind::User {
            let start = rendered.source().find(&self.text)?;
            rendered.range_for_source(start..start + self.text.len())?
        } else {
            return None;
        };
        Highlight::new(&row.id, text, range)
    }

    fn locate(
        &self,
        lines: &[Line],
        documents: &mut crate::markdown::Documents,
        cx: &mut Context<TranscriptPane>,
    ) -> Placement {
        let Some(start) = lines
            .iter()
            .position(|line| surface(line).is_some_and(|row| self.owns(&row.turn)))
        else {
            return Placement::Absent;
        };
        let mut rows = lines[start..]
            .iter()
            .take(ROW_LIMIT)
            .filter_map(surface)
            .peekable();
        let mut document = Document::default();
        let mut source = Vec::new();
        while let Some(row) = rows.next_if(|row| self.owns(&row.turn)) {
            let Some(rendered) = documents.rendered(row, cx) else {
                return Placement::Parsing(row.id.clone());
            };
            document.push(&row.id, rendered.as_str());
            source.push((row, rendered));
        }
        let mut hits = document.locate(&self.text);
        if hits.is_empty() {
            hits = source
                .iter()
                .filter_map(|(row, text)| self.source_range(row, text))
                .collect();
        }
        if hits.is_empty() {
            let mut remaining = document.begin_continuation(&self.text);
            if remaining == 0 {
                return Placement::Ready(start, hits);
            }
            for row in rows {
                if remaining == 0 {
                    break;
                }
                let Some(rendered) = documents.rendered(row, cx) else {
                    return Placement::Parsing(row.id.clone());
                };
                document.push(&row.id, rendered.as_str());
                remaining = remaining.saturating_sub(locator::content_len(rendered.as_str()));
            }
            hits = document.locate(&self.text);
        }
        let index = hits
            .first()
            .and_then(|hit| {
                lines[start..]
                    .iter()
                    .take(ROW_LIMIT)
                    .position(|line| line.id() == hit.row)
            })
            .map_or(start, |offset| start + offset);
        Placement::Ready(index, hits)
    }
}

fn surface(line: &Line) -> Option<&Row> {
    let row = line.message()?;
    match &row.kind {
        Kind::User | Kind::Fragment(..) | Kind::Plan => Some(row),
        Kind::Block(_) if row.tool().is_none() && row.text().is_some() => Some(row),
        _ => None,
    }
}

enum Placement {
    Absent,
    Parsing(String),
    Ready(usize, Vec<Highlight>),
    Expand(crate::rows::WorkLocation, Highlight),
}

impl Reveal {
    pub fn awaiting(&self, id: &str) -> bool {
        self.parsing.as_deref() == Some(id)
    }

    pub fn highlight(&mut self, id: &str, text: &RenderedText) -> (Option<Range<usize>>, bool) {
        let Some((index, hit)) = self
            .highlights
            .iter()
            .enumerate()
            .find(|(_, hit)| hit.row == id)
        else {
            return (None, false);
        };
        if !hit.valid(text.as_str()) {
            return (None, false);
        }
        let scroll = index == 0 && std::mem::take(&mut self.scroll);
        (Some(hit.range.clone()), scroll)
    }
}

impl TranscriptPane {
    fn show_quote(&mut self, item_ix: usize, highlights: Vec<Highlight>) {
        let viewport = self.list.viewport_bounds();
        self.list.pause_following_tail();
        if !self.list.bounds_for_item(item_ix).is_some_and(|bounds| {
            bounds.top() >= viewport.top() && bounds.bottom() <= viewport.bottom()
        }) {
            self.list.scroll_to(ListOffset {
                item_ix,
                offset_in_item: -(viewport.size.height * 0.35),
            });
        }
        self.quote.scroll = !highlights.is_empty();
        self.quote.highlights = highlights;
    }

    pub fn reveal_quote(&mut self, markup: &str, cx: &mut Context<Self>) {
        let Some(quote) = Quote::parse(markup) else {
            return;
        };
        self.search.cancel_reveal();
        self.tool_reveal = None;
        self.quote = Reveal {
            pending: Some(quote),
            pages: PAGE_LIMIT,
            ..Default::default()
        };
        self.continue_reveal(cx);
        cx.notify();
    }

    fn quote_placement(&mut self, cx: &mut Context<Self>) -> Option<Placement> {
        let quote = self.quote.pending.as_ref()?;
        let visible = quote.locate(&self.rows, &mut self.documents, cx);
        match &visible {
            Placement::Absent => {}
            Placement::Ready(_, hits) if hits.is_empty() => {}
            _ => return Some(visible),
        }
        let request = if self.conversation.is_some() {
            self.visible_history().before.clone().map(Request::Older)
        } else if let Some(turn) = self.history.turns.iter().find(|turn| quote.owns(turn)) {
            if turn.item.role != "assistant" {
                return Some(visible);
            }
            if let Some(work) = quote.hidden_work(turn, &self.rows, &mut self.documents, cx) {
                return Some(work);
            }
            self.quote.details.next(turn)
        } else {
            self.history.before.clone().map(Request::Older)
        };
        if self.subagent.is_none()
            && self.quote.pages > 0
            && let Some(request) = request
            && !self.errors.contains_key(&request)
        {
            self.quote.pages -= 1;
            self.quote.waiting = Some(request.clone());
            self.load(request, cx);
            return None;
        }
        Some(visible)
    }

    pub(crate) fn continue_reveal(&mut self, cx: &mut Context<Self>) {
        if !self.ready
            || self
                .quote
                .waiting
                .as_ref()
                .is_some_and(|request| self.pending.contains(request))
        {
            return;
        }
        self.quote.waiting = None;
        self.quote.parsing = None;
        let Some(placement) = self.quote_placement(cx) else {
            return;
        };
        match placement {
            Placement::Parsing(id) => {
                self.quote.parsing = Some(id);
                return;
            }
            Placement::Ready(index, hits) => self.show_quote(index, hits),
            Placement::Expand(location, hit) => {
                let id = location.expand(&mut self.disclosure);
                self.project(cx);
                if let Some(index) = self.rows.iter().position(|row| row.id() == id) {
                    self.show_quote(index, vec![hit]);
                } else {
                    self.quote.missing = true;
                }
            }
            Placement::Absent => self.quote.missing = true,
        }
        self.quote.pending = None;
        self.quote.clear = Some(cx.spawn(async move |weak, cx| {
            cx.background_executor().timer(Duration::from_secs(2)).await;
            let _ = weak.update(cx, |pane, cx| {
                pane.quote.highlights.clear();
                pane.quote.missing = false;
                cx.notify();
            });
        }));
        cx.notify();
    }
}
#[cfg(test)]
mod tests;
