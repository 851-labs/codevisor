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

#[derive(Debug)]
pub(crate) struct Matches {
    line: usize,
    pub id: String,
    pub indices: Range<usize>,
}

pub(crate) enum Navigation {
    Idle,
    Searching(isize),
    Reveal,
}

impl Navigation {
    pub fn step(&mut self, forward: bool, results: &mut Results) -> bool {
        let delta = if forward { 1 } else { -1 };
        if let Self::Searching(pending) = self {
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
        let Self::Searching(pending) = self else {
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
    pub fn current(&self) -> Option<&Matches> {
        self.rows
            .get(self.rows.partition_point(|r| r.indices.end <= self.active))
    }

    fn preserved_index(&self, old: &Self) -> Option<usize> {
        let previous = old.current()?;
        let next = self.rows.iter().find(|row| row.id == previous.id)?;
        let ordinal = old.active - previous.indices.start;
        (ordinal < next.indices.len()).then_some(next.indices.start + ordinal)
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
mod tests {
    mod refresh;
    use super::*;
    use crate::{
        model::History,
        rows::{Disclosure, timeline},
        tests::page,
    };
    use serde_json::json;

    fn replies(entries: &[(&str, &str)]) -> Vec<Line> {
        let mut history = History::default();
        let items = entries
            .iter()
            .enumerate()
            .map(|(sequence, (id, text))| {
                let mut reply = crate::tests::assistant(id, sequence as u64);
                reply["text"] = json!(text);
                reply["isGenerating"] = false.into();
                reply
            })
            .collect();
        history.snapshot(page(items, 0, None));
        timeline(&history, &Disclosure::default())
    }

    fn matches(text: &str) -> Results {
        let lines = replies(&[("answer", text)]);
        Index::default().search(&lines, "hit", 0).1
    }

    #[test]
    fn steps_during_a_new_query_wrap_once_results_arrive_and_only_reveal_once() {
        let mut navigation = Navigation::Searching(0);
        let mut empty = Results::default();
        for forward in [false, true, false] {
            assert!(!navigation.step(forward, &mut empty));
        }
        assert!(!navigation.take_reveal());
        let mut first = matches("hit hit hit");
        assert!(navigation.publish(&mut first, &empty));
        assert_eq!(first.active, 2);
        assert!(navigation.take_reveal());
        assert!(!navigation.take_reveal());
        assert!(navigation.step(true, &mut first));
        assert_eq!(first.active, 0);
        assert!(navigation.take_reveal());
    }

    #[test]
    fn refresh_does_not_queue_navigation_or_reveal_a_replacement_match() {
        let mut navigation = Navigation::Idle;
        let mut empty = Results::default();
        assert!(!navigation.step(false, &mut empty));
        let mut first = matches("hit hit");
        assert!(!navigation.publish(&mut first, &empty));
        assert_eq!(first.active, 0);
        assert!(!navigation.take_reveal());
        assert!(navigation.step(true, &mut first));
        let mut edited = matches("hit");
        assert!(!navigation.publish(&mut edited, &first));
        assert!(!navigation.take_reveal());
    }

    #[test]
    fn starting_below_every_match_selects_the_nearest_occurrence_above() {
        let rows = replies(&[("a", "hit"), ("b", "hit hit"), ("c", "other")]);
        let (_, mut found) = Index::default().search(&rows, "hit", rows.len() - 1);
        assert_eq!((found.count, found.active), (3, 2));
        found.advance(1);
        assert_eq!(found.active, 0);
        found.advance(-1);
        assert_eq!(found.active, 2);
    }

    #[test]
    fn refresh_tracks_the_same_occurrence_then_falls_back_to_the_previous_index() {
        let original = replies(&[("a", "hit"), ("b", "hit hit"), ("c", "hit")]);
        let (index, mut found) = Index::default().search(&original, "hit", 0);
        found.advance(2);

        let prepended = replies(&[
            ("older", "hit hit"),
            ("a", "hit"),
            ("b", "hit hit"),
            ("c", "hit"),
        ]);
        let (index, mut refreshed) = index.search(&prepended, "hit", 0);
        assert!(refreshed.preserve(&found));
        assert_eq!((refreshed.count, refreshed.active), (6, 4));

        let edited = replies(&[
            ("older", "hit hit"),
            ("a", "hit"),
            ("b", "hit"),
            ("c", "hit"),
        ]);
        let (index, mut fewer) = index.search(&edited, "hit", 0);
        assert!(!fewer.preserve(&refreshed));
        assert_eq!(fewer.current().unwrap().id, edited.last().unwrap().id());
        let remaining = replies(&[("a", "hit")]);
        let (_, mut removed) = index.search(&remaining, "hit", 0);
        assert!(!removed.preserve(&fewer));
        assert_eq!((removed.count, removed.active), (1, 0));
    }

    #[test]
    fn searching_part_of_a_ligature_highlights_the_whole_character() {
        let text = "ﬁle and cafe\u{301}";
        let rows = replies(&[("a", text)]);
        let id = rows.last().unwrap().id();
        let (index, found) = Index::default().search(&rows, "f", 0);
        let ranges = found.highlights(id, text);
        assert_eq!(ranges[0], (0.."ﬁ".len(), true));
        let (_, found) = index.search(&rows, "cafe", 0);
        let ranges = found.highlights(id, text);
        assert_eq!(&text[ranges[0].0.clone()], "cafe\u{301}");
    }

    #[test]
    fn find_counts_only_visible_quote_excerpts_and_highlights_the_right_occurrence() {
        let excerpt = format!("Café {}", "🦐".repeat(75));
        let prompt = format!(
            "**literal** <codevisor-quote role=\"assistant\" message=\"hidden\">Café\n\t{} hidden</codevisor-quote> hidden",
            "🦐".repeat(75)
        );
        let mut history = History::default();
        history.snapshot(page(
            vec![json!({
                "id":"u","sequence":0,"role":"user","revision":1,"text":prompt,
                "isGenerating":false,"hasDetails":false
            })],
            0,
            None,
        ));
        let lines = timeline(&history, &Disclosure::default());
        let rendered = format!("**literal** “{excerpt}…” hidden");
        let (index, label) = Index::default().search(&lines, &format!("“{excerpt}…”"), 0);
        assert_eq!(label.count, 1);
        let start = "**literal** ".len();
        let end = rendered.len() - " hidden".len();
        assert_eq!(label.highlights("u:user", &rendered), [(start..end, true)]);

        let (_, found) = index.search(&lines, "hidden", 0);
        assert_eq!(found.count, 1);
        assert_eq!(
            found.highlights("u:user", &rendered),
            [(end + 1..rendered.len(), true)]
        );
    }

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
