use crate::{
    QuotedPrompt, TranscriptEvent, TranscriptPane,
    drag::{Endpoint, Extent},
    find_index::plain_text,
    markdown::quote,
    quote::readable,
    rows::{Kind, Line, Row},
};
use gpui::{App, Context};

#[derive(Clone)]
pub(crate) struct Excerpt {
    pub(super) role: String,
    pub(super) message: String,
    pub(super) prompt: QuotedPrompt,
}

impl Excerpt {
    fn new(row: &Row, prompt: QuotedPrompt) -> Self {
        let item = &row.turn.item;
        let id = if row.kind == Kind::User {
            item.message_id.as_ref().unwrap_or(&item.id)
        } else {
            &item.id
        };
        Self {
            role: item.role.clone(),
            message: id.to_ascii_uppercase(),
            prompt,
        }
    }

    pub(super) fn message(row: &Row) -> Self {
        let prompt = match &row.kind {
            Kind::User => user_prompt(row, row.text().unwrap_or_default()),
            Kind::Fragment(..) if row.turn.bubble.is_some() => {
                QuotedPrompt::plain(crate::bot_history::copy_text(row))
            }
            Kind::Fragment(..) => QuotedPrompt::plain(
                row.turn
                    .response()
                    .map(|(_, m)| m.text.clone())
                    .unwrap_or_default(),
            ),
            _ => QuotedPrompt::plain(row.text().unwrap_or_default()),
        };
        Self::new(row, prompt)
    }

    pub(super) fn copy(&self, cx: &mut App) {
        self.prompt.copy(cx);
    }

    pub(super) fn add(&self, cx: &mut Context<TranscriptPane>) {
        cx.emit(TranscriptEvent::Quote(quote(
            &self.role,
            &self.message,
            &self.prompt.text,
        )));
    }
}

fn linked_user(row: &Row) -> bool {
    row.kind == Kind::User
        && row.turn.bubble.is_none()
        && row.turn.item.role == "user"
        && row.turn.item.origin.as_deref() != Some("event")
        && !row.turn.is_marker()
}

fn user_prompt(row: &Row, source: &str) -> QuotedPrompt {
    if linked_user(row) {
        QuotedPrompt::from_prompt(source)
    } else {
        QuotedPrompt::plain(readable(source))
    }
}

impl TranscriptPane {
    pub(super) fn mounted_excerpt(&self, selected: &str, cx: &App) -> Option<Excerpt> {
        let parts = self
            .rows
            .iter()
            .filter_map(Line::message)
            .filter_map(|row| {
                let state = self.documents.get(&row.id, cx)?;
                let text = state.selected_text();
                if text.trim().is_empty() {
                    return None;
                }
                let prompt = if linked_user(row) && !state.is_parsing() {
                    state.selected_source_range().and_then(|range| {
                        QuotedPrompt::mounted(row.text()?, &state.rendered_text(), range, &text)
                    })
                } else {
                    None
                };
                Some((row, text, prompt))
            });
        mounted_text(parts, selected)
    }
}

pub(super) fn mounted_text<'a>(
    parts: impl Iterator<Item = (&'a Row, String, Option<QuotedPrompt>)>,
    selected: &str,
) -> Option<Excerpt> {
    let mut first = None;
    let mut remaining = selected;
    let mut prompt = QuotedPrompt::default();
    for (row, text, linked) in parts {
        let anchor = *first.get_or_insert(row);
        let separator = if remaining.len() == selected.len() {
            ""
        } else {
            "\n"
        };
        let Some(rest) = remaining
            .strip_prefix(separator)
            .and_then(|s| s.strip_prefix(&text))
        else {
            return Some(Excerpt::new(anchor, QuotedPrompt::plain(selected)));
        };
        remaining = rest;
        prompt.push_str(separator);
        if let Some(linked) = linked {
            prompt.append(linked);
        } else {
            prompt.push_str(&text);
        }
    }
    if !remaining.is_empty() {
        prompt = QuotedPrompt::plain(selected);
    }
    Some(Excerpt::new(first?, prompt))
}

struct Part<'a> {
    index: usize,
    row: &'a Row,
    prompt: QuotedPrompt,
}

fn selected_parts<'a>(lines: &'a [Line], extent: &'a Extent) -> impl Iterator<Item = Part<'a>> {
    lines.iter().enumerate().filter_map(move |(index, line)| {
        let range = extent.range(index)?;
        let row = line.message()?;
        let source = row.text()?;
        let prompt = if let Some(selected) = extent.endpoint_text(index) {
            if linked_user(row) {
                QuotedPrompt::endpoint(source, range, selected)
                    .unwrap_or_else(|| QuotedPrompt::plain(selected))
            } else {
                QuotedPrompt::plain(selected)
            }
        } else if range == (0..usize::MAX) {
            match row.kind {
                Kind::User => user_prompt(row, source.trim_matches('\n')),
                Kind::Fragment(..) | Kind::Plan | Kind::Block(_) if row.tool().is_none() => {
                    QuotedPrompt::plain(plain_text(source).trim_matches('\n'))
                }
                _ => return None,
            }
        } else {
            return None;
        };
        (!prompt.text.trim().is_empty()).then_some(Part { index, row, prompt })
    })
}

pub(super) fn has_content(lines: &[Line], extent: &Extent) -> bool {
    selected_parts(lines, extent).next().is_some()
}

impl Extent {
    pub(crate) fn into_anchor(self, lines: &[Line]) -> Option<Endpoint> {
        match self {
            Self::Span { anchor, .. } => Some(anchor),
            Self::All => {
                let first = selected_parts(lines, &self).next()?;
                let text = if first.row.kind == Kind::User {
                    QuotedPrompt::displayed(first.row.text()?)
                } else {
                    first.prompt.text
                };
                Some(Endpoint::new(first.index, &first.row.id, 0, &text))
            }
        }
    }
}

pub(super) fn transcript_text(lines: &[Line], extent: &Extent) -> Option<Excerpt> {
    let mut parts = selected_parts(lines, extent);
    let first = parts.next()?;
    let mut prompt = first.prompt;
    for part in parts {
        prompt.push_str("\n\n");
        prompt.append(part.prompt);
    }
    Some(Excerpt::new(first.row, prompt))
}
