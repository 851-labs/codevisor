mod refresh;
mod visible;

use crate::{
    model::Turn,
    rows::{Kind, Line, Row},
};
use icu_normalizer::DecomposingNormalizer;
use icu_properties::{CodePointSetData, props::Diacritic};
use markdown::mdast::Node;
use std::{
    collections::HashMap,
    ops::Range,
    sync::{Arc, Weak},
};

#[derive(Clone, Default)]
pub(crate) struct Index {
    cache: HashMap<String, (Weak<Turn>, Arc<str>)>,
}

#[derive(Debug, Default)]
pub(crate) struct Results {
    pub count: usize,
    pub active: usize,
    pub query: String,
    rows: Vec<Matches>,
}

#[derive(Clone, Debug)]
pub(crate) struct Matches {
    line: usize,
    pub id: String,
    pub indices: Range<usize>,
}

pub(crate) enum Navigation {
    Idle,
    Restoring(Bookmark, isize),
    Searching(Option<Matches>, isize),
    Reveal,
}

#[derive(Clone)]
pub(crate) struct Bookmark {
    pub query: Box<str>,
    hit: Option<(Box<str>, usize)>,
}

impl Bookmark {
    pub fn capture(query: &str, results: &Results) -> Option<Self> {
        if query.len() > 1024 {
            return None;
        }
        let hit = results
            .current()
            .filter(|row| row.id.len() <= 512 && results.query == fold(query))
            .map(|row| (row.id.as_str().into(), results.active - row.indices.start));
        Some(Self {
            query: query.into(),
            hit,
        })
    }
}

impl Navigation {
    pub fn refine(&self, results: &Results, rows: &[Line], top: usize) -> (Self, usize) {
        let hit = match self {
            Self::Searching(anchor, _) => anchor.as_ref(),
            _ => results.current(),
        };
        if let Some(hit) = hit
            && let Some(start) = hit.locate(rows)
        {
            return (Self::Searching(Some(hit.clone()), 0), start);
        }
        (Self::Searching(None, 0), top)
    }

    pub fn step(&mut self, forward: bool, results: &mut Results) -> bool {
        let delta = if forward { 1 } else { -1 };
        if let Self::Searching(_, pending) | Self::Restoring(_, pending) = self {
            *pending += delta;
            return false;
        }
        if results.count == 0 {
            return false;
        }
        results.advance(delta);
        *self = Self::Reveal;
        true
    }

    pub fn publish(&mut self, results: &mut Results, previous: &Results) -> bool {
        if let Self::Restoring(mark, steps) = self {
            if let Some((row, occurrence)) = &mark.hit
                && let Some(index) = results.index_in(row, *occurrence)
            {
                results.active = index;
            }
            if *steps == 0 {
                *self = Self::Idle;
                return false;
            }
            *self = Self::Searching(None, *steps);
        }
        let Self::Searching(_, pending) = self else {
            if !results.preserve(previous) {
                *self = Self::Idle;
            }
            return false;
        };
        results.advance(*pending);
        if results.count == 0 {
            *self = Self::Idle;
            return false;
        }
        *self = Self::Reveal;
        true
    }

    pub fn take_reveal(&mut self) -> bool {
        if !matches!(self, Self::Reveal) {
            return false;
        }
        *self = Self::Idle;
        true
    }
}

impl Index {
    pub fn search(mut self, lines: &[Line], query: &str, first: usize) -> (Self, Results) {
        let mut result = Results {
            query: fold(query),
            ..Default::default()
        };
        if result.query.is_empty() {
            return (self, result);
        }
        let mut start = None;
        for (i, line) in lines.iter().enumerate() {
            let Some(row) = line.message() else { continue };
            if !findable(row) {
                continue;
            }
            let Some(text) = row.text() else { continue };
            let entry = self.cache.entry(row.id.clone()).or_default();
            if !entry.0.ptr_eq(&Arc::downgrade(&row.turn)) {
                let plain = visible::row_text(row, text);
                *entry = (Arc::downgrade(&row.turn), fold(&plain).into());
            }
            let count = entry.1.matches(&result.query).count();
            if count == 0 {
                continue;
            }
            if i >= first {
                start.get_or_insert(result.count);
            }
            let indices = result.count..result.count + count;
            result.rows.push(Matches {
                line: i,
                id: row.id.clone(),
                indices,
            });
            result.count += count;
        }
        self.cache.retain(|_, (turn, _)| turn.strong_count() > 0);
        result.active = start.unwrap_or_else(|| result.count.saturating_sub(1));
        (self, result)
    }
}

impl Results {
    #[cfg(all(debug_assertions, feature = "ui-frames"))]
    pub(crate) fn matches_query(&self, query: &str) -> bool {
        self.query == fold(query)
    }

    pub fn current(&self) -> Option<&Matches> {
        self.rows
            .get(self.rows.partition_point(|r| r.indices.end <= self.active))
    }

    fn preserved_index(&self, old: &Self) -> Option<usize> {
        let previous = old.current()?;
        self.index_in(&previous.id, old.active - previous.indices.start)
    }

    fn index_in(&self, id: &str, ordinal: usize) -> Option<usize> {
        let next = self.rows.iter().find(|row| row.id == id)?;
        (ordinal < next.indices.len()).then(|| next.indices.start + ordinal)
    }

    pub fn preserve(&mut self, old: &Self) -> bool {
        let preserved = self.preserved_index(old);
        self.active = preserved.unwrap_or_else(|| old.active.min(self.count.saturating_sub(1)));
        preserved.is_some()
    }

    pub fn advance(&mut self, delta: isize) {
        if self.count > 0 {
            self.active = (self.active as isize + delta).rem_euclid(self.count as isize) as usize;
        }
    }

    pub fn highlights(&self, id: &str, text: &str) -> Vec<(Range<usize>, bool)> {
        let Some(row) = self.rows.iter().find(|r| r.id == id) else {
            return Vec::new();
        };
        let mut offsets = Vec::with_capacity(text.len());
        let mut normalized = String::new();
        for (i, c) in text.char_indices() {
            push_folded(&mut normalized, c);
            offsets.resize(normalized.len(), i);
        }
        offsets.push(text.len());
        normalized
            .match_indices(&self.query)
            .zip(row.indices.clone())
            .map(|((at, s), index)| {
                let end = at + s.len();
                let after_last = text.ceil_char_boundary(offsets[end - 1] + 1);
                (
                    offsets[at]..offsets[end].max(after_last),
                    index == self.active,
                )
            })
            .collect()
    }
}

fn findable(row: &Row) -> bool {
    match &row.kind {
        Kind::Plan | Kind::User | Kind::Fragment(..) => true,
        Kind::Block(key) => row
            .turn
            .response()
            .is_some_and(|(response, _)| response == key),
        _ => false,
    }
}

fn fold(text: &str) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    let mut result = String::with_capacity(text.len());
    for c in text.chars() {
        push_folded(&mut result, c);
    }
    result
}

fn push_folded(result: &mut String, c: char) {
    if c.is_ascii() {
        result.push(c.to_ascii_lowercase());
        return;
    }
    let diacritics = CodePointSetData::new::<Diacritic>();
    for ch in DecomposingNormalizer::new_nfkd().normalize_iter(std::iter::once(c)) {
        if ch.is_ascii() || !diacritics.contains(ch) {
            result.extend(ch.to_lowercase());
        }
    }
}

pub(crate) fn plain_text(text: &str) -> String {
    rendered_text(text).unwrap_or_else(|| text.into())
}

pub(crate) fn rendered_text(text: &str) -> Option<String> {
    let root = crate::markdown::parse(text)?;
    let mut result = String::new();
    append(&root, 0, &mut result);
    Some(result)
}

fn append(node: &Node, depth: usize, result: &mut String) {
    match node {
        Node::Image(image) => result.push_str(&image.alt),
        Node::ImageReference(image) => result.push_str(&image.alt),
        Node::Break(_) => result.push('\n'),
        Node::Definition(_) | Node::Html(_) | Node::ThematicBreak(_) => {}
        Node::List(list) => {
            for (i, child) in list.children.iter().enumerate() {
                let Node::ListItem(item) = child else {
                    continue;
                };
                if i > 0 {
                    result.push_str("\n\n");
                }
                if let Some(checked) = item.checked {
                    result.push(if checked { '☑' } else { '☐' });
                } else if let Some(start) = list.start {
                    result.push_str(&format!("{}.", start as usize + i));
                } else {
                    result.push(['•', '◦', '▪'][depth.min(2)]);
                }
                result.push('\t');
                append(child, depth + 1, result);
            }
        }
        _ => {
            let Some(children) = node.children() else {
                result.push_str(&node.to_string());
                return;
            };
            let separator = match node {
                Node::TableRow(_) => "\t",
                Node::Table(_) => "\n",
                Node::Root(_) | Node::Blockquote(_) | Node::ListItem(_) => "\n\n",
                _ => "",
            };
            let start = result.len();
            for (i, child) in children.iter().enumerate() {
                let before = result.len();
                if before > start || i > 0 && matches!(node, Node::TableRow(_)) {
                    result.push_str(separator);
                }
                let body = result.len();
                append(child, depth, result);
                if result.len() == body && !matches!(node, Node::TableRow(_)) {
                    result.truncate(before);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;
