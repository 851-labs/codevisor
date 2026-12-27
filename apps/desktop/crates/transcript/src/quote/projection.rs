use super::{PREFIX, QuotedPrompt, tags};
use gpui_component::text::RenderedText;
use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;

struct Label<'a> {
    range: Range<usize>,
    markup: &'a str,
}

impl super::Quote {
    pub(crate) fn displayed_links(source: &str) -> impl Iterator<Item = (Range<usize>, Self)> {
        display(source)
            .1
            .into_iter()
            .filter_map(|label| Some((label.range, Self::parse(label.markup)?)))
    }
}

pub(super) fn markdown<'a>(
    source: &'a str,
    mut link: impl FnMut(Range<usize>, &'a str, &str),
) -> String {
    let mut output = String::with_capacity(source.len());
    let mut cursor = 0;
    for (index, tag) in tags(source).enumerate() {
        escape(&mut output, &source[cursor..tag.range.start]);
        cursor = tag.range.end;
        let title = snippet(tag.text);
        output.push('[');
        let start = output.len();
        output.push_str("![");
        escape(&mut output, &title);
        output.push_str("](");
        output.push_str(super::badge::BADGE);
        output.push(')');
        link(
            start..output.len(),
            &source[tag.range],
            &format!("“{title}”"),
        );
        output.push_str("](");
        output.push_str(PREFIX);
        output.push_str(&index.to_string());
        output.push(')');
    }
    escape(&mut output, &source[cursor..]);
    output
}

impl QuotedPrompt {
    pub(crate) fn mounted(
        source: &str,
        rendered: &RenderedText,
        selection: Range<usize>,
        selected: &str,
    ) -> Option<Self> {
        let range = rendered.range_for_source(selection.clone())?;
        let mut labels = Vec::new();
        let expected = markdown(source, |span, markup, label| {
            if covers(&selection, &span)
                && let Some(range) = rendered.range_for_source(span)
                && rendered.as_str().get(range.clone()) == Some(label)
            {
                labels.push(Label { range, markup });
            }
        });
        if expected != rendered.source() {
            return None;
        }
        selection_prompt(rendered.as_str(), range, selected, labels)
    }

    pub(crate) fn endpoint(source: &str, range: Range<usize>, selected: &str) -> Option<Self> {
        let (text, labels) = display(source);
        let end = range.end.min(text.len());
        selection_prompt(&text, range.start..end, selected, labels)
    }

    pub fn displayed(source: &str) -> String {
        display(source).0
    }
}

fn display(source: &str) -> (String, Vec<Label<'_>>) {
    let mut output = String::new();
    let mut labels = Vec::new();
    let mut cursor = 0;
    for tag in tags(source) {
        output.push_str(&source[cursor..tag.range.start]);
        cursor = tag.range.end;
        let start = output.len();
        output.push('“');
        output.push_str(&snippet(tag.text));
        output.push('”');
        labels.push(Label {
            range: start..output.len(),
            markup: &source[tag.range],
        });
    }
    output.push_str(&source[cursor..]);
    (output, labels)
}

fn selection_prompt(
    rendered: &str,
    range: Range<usize>,
    selected: &str,
    labels: Vec<Label<'_>>,
) -> Option<QuotedPrompt> {
    let expected = rendered.get(range.clone())?;
    if selected != expected && selected.strip_suffix('\n') != Some(expected) {
        return None;
    }
    let mut prompt = QuotedPrompt::default();
    let mut cursor = range.start;
    for label in labels {
        if covers(&range, &label.range) {
            prompt.push_str(rendered.get(cursor..label.range.start)?);
            prompt.push_quote(label.markup)?;
            cursor = label.range.end;
        }
    }
    prompt.push_str(rendered.get(cursor..range.end)?);
    prompt.push_str(selected.get(expected.len()..)?);
    prompt.has_quotes().then_some(prompt)
}

fn covers(outer: &Range<usize>, inner: &Range<usize>) -> bool {
    outer.start <= inner.start && inner.end <= outer.end
}

fn snippet(text: &str) -> String {
    let mut graphemes = text
        .split_whitespace()
        .flat_map(|word| std::iter::once(" ").chain(word.graphemes(true)))
        .skip(1);
    let mut label: String = graphemes.by_ref().take(80).collect();
    if graphemes.next().is_some() {
        label.truncate(label.trim_end().len());
        label.push('…');
    }
    label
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
