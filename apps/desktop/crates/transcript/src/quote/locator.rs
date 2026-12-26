use std::ops::Range;

#[derive(Debug, Eq, PartialEq)]
pub(super) struct Highlight {
    pub row: String,
    pub range: Range<usize>,
    pub text: String,
}

impl Highlight {
    pub fn find(row: &str, text: &str, quote: &str) -> Option<Self> {
        Self::new(row, text, locate(text, quote, text.len())?)
    }

    pub fn new(row: &str, text: &str, range: Range<usize>) -> Option<Self> {
        let value = text.get(range.clone())?;
        (!value.trim().is_empty()).then(|| Self {
            row: row.to_owned(),
            range,
            text: value.to_owned(),
        })
    }

    pub fn valid(&self, text: &str) -> bool {
        text.get(self.range.clone()) == Some(self.text.as_str())
    }
}

#[derive(Default)]
pub(super) struct Document {
    text: String,
    rows: Vec<(String, Range<usize>)>,
    source_end: Option<usize>,
}

impl Document {
    pub fn push(&mut self, row: &str, text: &str) {
        let text = text.trim_end_matches('\n');
        if text.is_empty() {
            return;
        }
        if !self.text.is_empty() {
            self.text.push_str("\n\n");
        }
        let start = self.text.len();
        self.text.push_str(text);
        self.rows.push((row.to_owned(), start..self.text.len()));
    }

    pub fn locate(&self, quote: &str) -> Vec<Highlight> {
        let Some(range) = locate(
            &self.text,
            quote,
            self.source_end.unwrap_or(self.text.len()),
        ) else {
            return Vec::new();
        };
        self.rows
            .iter()
            .filter_map(|(id, row)| {
                let start = range.start.max(row.start);
                let end = range.end.min(row.end);
                if start >= end {
                    return None;
                }
                Highlight::new(
                    id,
                    &self.text[row.clone()],
                    start - row.start..end - row.start,
                )
            })
            .collect()
    }

    pub fn begin_continuation(&mut self, quote: &str) -> usize {
        self.source_end = Some(self.text.len());
        let Some(word) = quote.split_whitespace().next() else {
            return 0;
        };
        let Some(start) = self.text.rfind(word) else {
            return 0;
        };
        content_len(quote).saturating_sub(content_len(&self.text[start..]))
    }
}

pub(super) fn content_len(text: &str) -> usize {
    text.split_whitespace().map(str::len).sum()
}

pub(super) fn locate(text: &str, quote: &str, source_end: usize) -> Option<Range<usize>> {
    if quote.trim().is_empty() {
        return None;
    }
    if let Some(start) = text.find(quote).filter(|start| *start < source_end) {
        return Some(start..start + quote.len());
    }
    let needle = folded(quote.trim()).map(|(_, ch)| ch).collect::<String>();
    let haystack = folded(text).map(|(_, ch)| ch).collect::<String>();
    let start = haystack.find(&needle)?;
    let end = start + needle.len();
    let mut position = 0;
    let mut first = 0;
    for (offset, ch) in folded(text) {
        if position == start {
            first = offset;
        }
        position += ch.len_utf8();
        if position == end {
            return (first < source_end).then_some(first..offset + ch.len_utf8());
        }
    }
    None
}

fn folded(text: &str) -> impl Iterator<Item = (usize, char)> {
    let mut space = false;
    text.char_indices().filter_map(move |(offset, ch)| {
        let whitespace = ch.is_whitespace();
        let skip = space && whitespace;
        space = whitespace;
        (!skip).then_some((offset, if whitespace { ' ' } else { ch }))
    })
}
