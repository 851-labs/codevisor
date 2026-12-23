use crate::{
    model::Turn,
    quote::readable,
    rows::{Kind, Line, Row},
};
use icu_normalizer::DecomposingNormalizer;
use icu_properties::{CodePointSetData, props::Diacritic};
use markdown::{ParseOptions, mdast::Node, to_mdast};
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

#[derive(Debug)]
pub(crate) struct Matches {
    pub id: String,
    pub indices: Range<usize>,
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
                let plain = if row.kind == Kind::User {
                    readable(text)
                } else {
                    plain_text(text)
                };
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
                id: row.id.clone(),
                indices,
            });
            result.count += count;
        }
        self.cache.retain(|_, (turn, _)| turn.strong_count() > 0);
        result.active = start.unwrap_or_default();
        (self, result)
    }
}

impl Results {
    pub fn current(&self) -> Option<&Matches> {
        self.rows
            .get(self.rows.partition_point(|r| r.indices.end <= self.active))
    }

    pub fn preserve(&mut self, old: &Self) {
        if let Some(previous) = old.current()
            && let Some(next) = self.rows.iter().find(|r| r.id == previous.id)
        {
            self.active = (next.indices.start + old.active - previous.indices.start)
                .min(next.indices.end - 1);
        }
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
            .filter_map(|((at, s), index)| {
                let range = offsets[at]..offsets[at + s.len()];
                (!range.is_empty()).then_some((range, index == self.active))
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
    let Ok(root) = to_mdast(text, &ParseOptions::gfm()) else {
        return text.into();
    };
    let mut result = String::new();
    append(&root, 0, &mut result);
    result
}

// Mirror SettledMarkdownView's text surfaces, including the cell boundaries
// and list markers a user gets when copying an offscreen selection.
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
mod tests {
    use super::*;
    use crate::{
        model::History,
        rows::{Disclosure, timeline},
        tests::page,
    };
    use serde_json::json;

    #[test]
    fn find_uses_rendered_labels_wraps_and_maps_unicode_offsets() {
        let mut history = History::default();
        history.snapshot(page(vec![
            json!({"id":"x","sequence":0,"text":"Cafe one","role":"user","revision":1,"hasDetails":false,"isGenerating":false}),
            json!({"id":"a","sequence":1,"text":"[Café **one**](https://example.com/cafe) ＣＡＦＥ one","role":"assistant","revision":1,"hasDetails":false,"isGenerating":false})
        ],0,None));
        let lines = timeline(&history, &Disclosure::default());
        let (index, mut matches) = Index::default().search(&lines, "cafe one", 1);
        assert_eq!((matches.count, matches.active), (3, 1));
        let rendered = "Café one ＣＡＦＥ one";
        let ranges = matches.highlights(lines[2].id(), rendered);
        assert_eq!(&rendered[ranges[1].0.clone()], "ＣＡＦＥ one");
        assert!(ranges[0].1);
        matches.advance(2);
        assert_eq!(matches.current().unwrap().id, "x:user");
        matches.advance(-1);
        assert_eq!(matches.active, 2);
        let (_, hidden) = index.search(&lines, "example.com", 0);
        assert_eq!(hidden.count, 0);
    }
}
