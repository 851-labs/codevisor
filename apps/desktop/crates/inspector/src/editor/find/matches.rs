use crate::location::TEXT_LIMIT;
use regex::{Regex, RegexBuilder};
use std::ops::Range;

#[derive(Clone, Copy, Default, PartialEq)]
pub(super) struct Options {
    pub exact: bool,
    pub word: bool,
}

#[derive(Debug, PartialEq)]
pub(super) enum Replacement {
    Selection,
    All(String),
    Select(Range<usize>),
    None,
}

#[derive(Debug, PartialEq)]
pub(super) struct SizeLimit;

pub(super) struct Matches {
    text: String,
    pattern: Option<Regex>,
    word: bool,
    ranges: Vec<Range<u32>>,
}

impl Matches {
    pub fn new(text: String, query: &str, options: Options) -> Result<Self, regex::Error> {
        let pattern = if query.is_empty() {
            None
        } else {
            Some(
                RegexBuilder::new(&regex::escape(query))
                    .case_insensitive(!options.exact)
                    .build()?,
            )
        };
        let mut ranges = Vec::new();
        if let Some(pattern) = &pattern {
            for hit in pattern.find_iter(&text) {
                if !options.word || whole_word(&text, &hit.range()) {
                    ranges.push(hit.start() as u32..hit.end() as u32);
                }
            }
        }
        Ok(Self {
            text,
            pattern,
            word: options.word,
            ranges,
        })
    }

    pub fn len(&self) -> usize {
        self.ranges.len()
    }

    #[cfg(debug_assertions)]
    pub(super) fn first(&self) -> Option<Range<usize>> {
        self.ranges.first().map(expand)
    }

    pub fn position(&self, selection: &Range<usize>) -> Option<usize> {
        let index = self
            .ranges
            .binary_search_by_key(&selection.start, |r| r.start as usize)
            .ok()?;
        (self.ranges[index].end as usize == selection.end).then_some(index + 1)
    }

    pub fn next(&self, selection: &Range<usize>, backwards: bool) -> Option<Range<usize>> {
        if backwards {
            let before = self
                .ranges
                .partition_point(|r| r.end as usize <= selection.start);
            return self.ranges[..before]
                .last()
                .or_else(|| self.ranges.last())
                .map(expand);
        }
        let after = self
            .ranges
            .partition_point(|r| (r.start as usize) < selection.end);
        if let Some(prior) = self.ranges[..after].last()
            && prior.end as usize > selection.end
            && let Some(hit) = self.pattern.as_ref()?.find_at(&self.text, selection.end)
            && (!self.word || whole_word(&self.text, &hit.range()))
        {
            return Some(hit.range());
        }
        self.ranges
            .get(after)
            .or_else(|| self.ranges.first())
            .map(expand)
    }

    pub fn replace(
        &self,
        selection: Range<usize>,
        single: bool,
        with: &str,
    ) -> Result<Replacement, SizeLimit> {
        if single
            && !selection.is_empty()
            && let Some(selected) = self.text.get(selection.clone())
            && let Some(hit) = self
                .pattern
                .as_ref()
                .and_then(|pattern| pattern.find(selected))
            && hit.range() == (0..selected.len())
            && (!self.word || whole_word(&self.text, &selection))
        {
            capacity(self.text.len() - selection.len(), 1, with.len())?;
            return Ok(Replacement::Selection);
        }
        Ok(self
            .next(&selection, false)
            .map_or(Replacement::None, Replacement::Select))
    }

    pub fn replace_all(&self, with: &str) -> Result<String, SizeLimit> {
        let removed: usize = self.ranges.iter().map(|range| range.len()).sum();
        let mut output =
            String::with_capacity(capacity(self.text.len() - removed, self.len(), with.len())?);
        let mut end = 0;
        for range in self.ranges.iter().map(expand) {
            output.push_str(&self.text[end..range.start]);
            output.push_str(with);
            end = range.end;
        }
        output.push_str(&self.text[end..]);
        Ok(output)
    }

    pub fn highlights(&self, visible: Range<usize>) -> Vec<Range<usize>> {
        const MAX_MARKS: usize = 8192;
        let first = self
            .ranges
            .partition_point(|r| r.end as usize <= visible.start);
        let mut marks: Vec<Range<usize>> = Vec::new();
        for hit in self.ranges[first..].iter().take(MAX_MARKS * 4) {
            if hit.start as usize >= visible.end {
                break;
            }
            if let Some(last) = marks.last_mut()
                && last.end == hit.start as usize
            {
                last.end = hit.end as usize;
            } else if marks.len() < MAX_MARKS {
                marks.push(expand(hit));
            } else {
                break;
            }
        }
        marks
    }
}

fn capacity(retained: usize, count: usize, bytes: usize) -> Result<usize, SizeLimit> {
    count
        .checked_mul(bytes)
        .and_then(|n| retained.checked_add(n))
        .filter(|size| *size <= TEXT_LIMIT as usize)
        .ok_or(SizeLimit)
}

fn expand(range: &Range<u32>) -> Range<usize> {
    range.start as usize..range.end as usize
}

fn whole_word(text: &str, range: &Range<usize>) -> bool {
    let word = |c: char| c.is_alphanumeric() || c == '_';
    !text[..range.start].chars().next_back().is_some_and(word)
        && !text[range.end..].chars().next().is_some_and(word)
}
