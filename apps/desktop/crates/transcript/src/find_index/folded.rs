use icu_normalizer::DecomposingNormalizer;
use icu_properties::{CodePointSetData, props::Diacritic};
use std::ops::Range;

pub(super) struct Folded {
    text: String,
    expansions: Vec<Range<usize>>,
}

pub(super) struct Rendered {
    folded: Folded,
    offsets: Vec<Offset>,
}

#[derive(Default)]
struct Offset {
    folded: usize,
    source: usize,
}

pub(super) fn fold(text: &str) -> String {
    fold_with(text, |_, _, _| {})
}

impl Folded {
    pub(super) fn new(text: &str) -> Self {
        Self::with_offsets(text, |_| {})
    }

    pub(super) fn count(&self, query: &str) -> usize {
        if self.expansions.is_empty() {
            return self.text.matches(query).count();
        }
        self.spans(query).count()
    }

    fn with_offsets(text: &str, mut record: impl FnMut(Offset)) -> Self {
        let mut expansions = Vec::new();
        let text = fold_with(text, |source, start, folded| {
            let end = start + folded.len();
            if folded.chars().nth(1).is_some() {
                expansions.push(start..end);
            }
            if source.len() != folded.len() {
                record(Offset {
                    folded: end,
                    source: source.end,
                });
            }
        });
        Self { text, expansions }
    }

    fn spans(&self, query: &str) -> impl Iterator<Item = Range<usize>> {
        let text = self.text.as_str();
        let mut expansions = self.expansions.iter().peekable();
        let mut base = 0;
        let mut matches = text.match_indices(query);
        std::iter::from_fn(move || {
            let (at, matched) = matches.next()?;
            let start = base + at;
            let mut span = start..start + matched.len();
            while let Some(glyph) = expansions.next_if(|glyph| glyph.start < span.end) {
                if glyph.end <= span.start {
                    continue;
                }
                span.start = span.start.min(glyph.start);
                if glyph.end > span.end {
                    span.end = glyph.end;
                    base = span.end;
                    matches = text[base..].match_indices(query);
                }
            }
            Some(span)
        })
    }
}

impl Rendered {
    pub(super) fn new(text: &str) -> Self {
        let mut offsets = Vec::new();
        let folded = Folded::with_offsets(text, |offset| offsets.push(offset));
        Self { folded, offsets }
    }

    pub(super) fn spans(&self, query: &str) -> impl Iterator<Item = Range<usize>> {
        let mut offsets = self.offsets.iter().peekable();
        let mut last = Offset::default();
        let mut source = move |at: usize| {
            while let Some(offset) = offsets.next_if(|offset| offset.folded <= at) {
                last.folded = offset.folded;
                last.source = offset.source;
            }
            last.source + (at - last.folded)
        };
        self.folded
            .spans(query)
            .map(move |span| source(span.start)..source(span.end))
    }
}

fn fold_with(text: &str, mut record: impl FnMut(Range<usize>, usize, &str)) -> String {
    if text.is_ascii() {
        return text.to_ascii_lowercase();
    }
    let mut result = String::with_capacity(text.len());
    for (i, c) in text.char_indices() {
        if c.is_ascii() {
            result.push(c.to_ascii_lowercase());
            continue;
        }
        let start = result.len();
        push_folded(&mut result, c);
        record(i..i + c.len_utf8(), start, &result[start..]);
    }
    result
}

fn push_folded(result: &mut String, c: char) {
    let diacritics = CodePointSetData::new::<Diacritic>();
    for ch in DecomposingNormalizer::new_nfkd().normalize_iter(std::iter::once(c)) {
        if ch.is_ascii() || !diacritics.contains(ch) {
            match ch {
                'ß' | 'ẞ' => result.push_str("ss"),
                'ς' => result.push('σ'),
                _ => result.extend(ch.to_lowercase()),
            }
        }
    }
}
