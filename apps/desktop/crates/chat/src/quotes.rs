use desktop_transcript::QuotedPrompt;
use gpui::{App, ClipboardItem, Context, Div, Entity, Focusable, Window, div, prelude::*};
use gpui_component::input::{Copy, Cut, InlineToken, InlineTokenSpan, InputContent, TextareaState};
use serde::{Deserialize, Serialize};
use std::ops::Range;

fn badge(markup: &str, body: &str) -> InlineToken {
    let mut label = String::new();
    for word in body.split_whitespace() {
        if !label.is_empty() {
            label.push(' ');
        }
        label.extend(word.chars().filter(|c| !c.is_control()).take(81));
        if label.chars().count() > 80 {
            label = label
                .chars()
                .take(80)
                .collect::<String>()
                .trim_end()
                .to_owned();
            label.push('…');
            break;
        }
    }
    if label.is_empty() {
        label.push_str("Quote");
    }
    InlineToken::new(markup.to_owned(), label)
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct QuoteLinks(Option<Vec<Range<usize>>>);

impl QuoteLinks {
    pub fn is_implicit(&self) -> bool {
        self.0.is_none()
    }

    pub fn capture(editor: &TextareaState) -> (String, Self) {
        if editor.tokens().is_empty() {
            let source = editor.text().to_string();
            let links = Self(source.contains("<codevisor-quote ").then(Vec::new));
            return (source, links);
        }
        Self::from_content(&editor.content())
    }

    pub fn join<'a>(parts: impl IntoIterator<Item = (&'a str, &'a Self)>) -> (String, Self) {
        let mut combined = String::new();
        let mut ranges = Vec::new();
        for (text, links) in parts {
            if text.is_empty() {
                continue;
            }
            if !combined.is_empty() {
                combined.push_str("\n\n");
            }
            let offset = combined.len();
            let content = links.restore(text.to_owned());
            let expanded = expand_range(&content, 0..content.text().len(), |r| {
                ranges.push(r.start + offset..r.end + offset);
            });
            combined.push_str(&expanded);
        }
        let explicit = !ranges.is_empty() || combined.contains("<codevisor-quote ");
        (combined, Self(explicit.then_some(ranges)))
    }

    fn from_content(content: &InputContent) -> (String, Self) {
        let mut ranges = Vec::with_capacity(content.tokens().len());
        let source = expand_range(content, 0..content.text().len(), |range| ranges.push(range));
        (source, Self(Some(ranges)))
    }

    pub fn restore(&self, source: String) -> InputContent {
        let Some(ranges) = &self.0 else {
            return restore(source);
        };
        if !ranges.is_empty()
            && let Some(prompt) = QuotedPrompt::from_ranges(&source, ranges)
            && let Some(content) = input_content(&prompt)
        {
            return content;
        }
        InputContent::new(source)
    }
}

pub(crate) fn restore(source: String) -> InputContent {
    if !source.contains("<codevisor-quote ") {
        return InputContent::new(source);
    }
    input_content(&QuotedPrompt::from_prompt(&source)).unwrap_or_else(|| InputContent::new(source))
}

fn input_content(prompt: &QuotedPrompt) -> Option<InputContent> {
    let mut text = String::new();
    let mut spans = Vec::new();
    prompt.parts(|part, markup| {
        let Some(markup) = markup else {
            text.push_str(part);
            return;
        };
        let token = badge(markup, part);
        let start = text.len();
        text.push_str(token.text());
        spans.push((start..text.len(), token));
    });
    let mut content = InputContent::new(text);
    for (span, token) in spans {
        content = content.with_token(span, token).ok()?;
    }
    Some(content)
}

pub(crate) fn prompt(editor: &TextareaState) -> String {
    if editor.tokens().is_empty() {
        return editor.text().to_string();
    }
    expand(&editor.content())
}

fn expand(content: &InputContent) -> String {
    render_range(content, 0..content.text().len())
}

fn selected_tokens<'a>(
    content: &'a InputContent,
    selection: &Range<usize>,
) -> &'a [InlineTokenSpan] {
    let spans = content.tokens();
    let first = spans.partition_point(|span| span.range().start < selection.start);
    let rest = &spans[first..];
    &rest[..rest.partition_point(|span| span.range().end <= selection.end)]
}

fn render_range(content: &InputContent, selection: Range<usize>) -> String {
    expand_range(content, selection, |_| {})
}

fn expand_range(
    content: &InputContent,
    selection: Range<usize>,
    mut quote: impl FnMut(Range<usize>),
) -> String {
    let mut source = String::new();
    let mut offset = selection.start;
    for span in selected_tokens(content, &selection) {
        let range = span.range();
        source.push_str(&content.text()[offset..range.start]);
        let start = source.len();
        source.push_str(span.token().id());
        quote(start..source.len());
        offset = range.end;
    }
    source.push_str(&content.text()[offset..selection.end]);
    source
}

fn copied_prompt(content: &InputContent, selections: &[Range<usize>]) -> Option<QuotedPrompt> {
    let mut prompt = QuotedPrompt::default();
    let mut previous_end = 0;
    for (index, selection) in selections.iter().enumerate() {
        if selection.start < previous_end {
            return None;
        }
        if index != 0 {
            prompt.push_str("\n");
        }
        let mut offset = selection.start;
        for span in selected_tokens(content, selection) {
            let range = span.range();
            prompt.push_str(content.text().get(offset..range.start)?);
            prompt.push_quote(span.token().id())?;
            offset = range.end;
        }
        prompt.push_str(content.text().get(offset..selection.end)?);
        previous_end = selection.end;
    }
    prompt.has_quotes().then_some(prompt)
}

fn pasted_content(item: &ClipboardItem) -> Option<InputContent> {
    input_content(&QuotedPrompt::from_clipboard(item)?)
}

pub(crate) fn copyable(body: gpui::Stateful<Div>, source: gpui::SharedString) -> gpui::AnyElement {
    if source.is_empty() {
        return body.into_any_element();
    }
    with_copy(body, move |cx| QuotedPrompt::from_prompt(&source).copy(cx))
}

pub(crate) fn editor_message(content: &InputContent) -> QuotedPrompt {
    let range = 0..content.text().len();
    copied_prompt(content, std::slice::from_ref(&range)).unwrap_or_else(|| {
        let mut plain = QuotedPrompt::default();
        plain.push_str(content.text());
        plain
    })
}

pub(crate) fn with_copy(
    body: gpui::Stateful<Div>,
    copy: impl Fn(&mut App) + Clone + 'static,
) -> gpui::AnyElement {
    use gpui_component::menu::{ContextMenuExt, PopupMenuItem};
    use gpui_kit_assets::IconName;

    body.context_menu(move |menu, _, _| {
        let copy = copy.clone();
        menu.item(
            PopupMenuItem::new("Copy")
                .icon(IconName::Copy)
                .on_click(move |_, _, cx| copy(cx)),
        )
    })
    .into_any_element()
}

pub fn clipboard(editor: &Entity<TextareaState>) -> Div {
    let copy = editor.clone();
    let cut = editor.clone();
    div()
        .capture_action(move |_: &Copy, window, cx| copy_selection(&copy, false, window, cx))
        .capture_action(move |_: &Cut, window, cx| copy_selection(&cut, true, window, cx))
}

fn copy_selection(editor: &Entity<TextareaState>, cut: bool, window: &mut Window, cx: &mut App) {
    let state = editor.read(cx);
    if !editor.focus_handle(cx).is_focused(window)
        || !state.is_copyable()
        || state.is_composing()
        || (cut && !state.is_editable())
    {
        return;
    }
    let mut selections = state
        .selections()
        .into_iter()
        .map(|(range, _)| range)
        .filter(|range| !range.is_empty())
        .collect::<Vec<_>>();
    if selections.is_empty() {
        return;
    }
    selections.sort_by_key(|range| range.start);
    let prompt = (!state.tokens().is_empty())
        .then(|| copied_prompt(&state.content(), &selections))
        .flatten();
    let Some(prompt) = prompt else {
        QuotedPrompt::invalidate_pending_copy(cx);
        return;
    };
    prompt.copy(cx);
    if cut {
        editor.update(cx, |editor, cx| editor.replace("", window, cx));
    }
    cx.stop_propagation();
}

pub fn paste(
    editor: &Entity<TextareaState>,
    item: &ClipboardItem,
    window: &mut Window,
    cx: &mut App,
) -> bool {
    let state = editor.read(cx);
    if !editor.focus_handle(cx).is_focused(window)
        || !state.is_editable()
        || state.is_composing()
        || !QuotedPrompt::is_current(item, cx)
    {
        return false;
    }
    let Some(content) = pasted_content(item) else {
        return false;
    };
    editor.update(cx, |editor, cx| {
        editor.begin_undo_group();
        paste_content(editor, &content, window, cx);
        editor.end_undo_group();
    });
    true
}

fn paste_content(
    editor: &mut TextareaState,
    content: &InputContent,
    window: &mut Window,
    cx: &mut Context<TextareaState>,
) {
    let mut selections = editor.selections();
    if selections.len() == 1 {
        return paste_range(editor, content, 0..content.text().len(), window, cx);
    }

    let mut targets = selections.iter_mut().collect::<Vec<_>>();
    targets.sort_by_key(|target| target.0.start);
    let sources = paste_ranges(content.text(), targets.len());
    let mut shift = 0;
    for (target, source) in targets.into_iter().zip(sources) {
        let start = target.0.start.saturating_add_signed(shift);
        editor.set_selected_range(start..start + target.0.len(), cx);
        paste_range(editor, content, source, window, cx);
        let caret = editor.cursor();
        shift = caret as isize - target.0.end as isize;
        *target = (caret..caret, false);
    }
    editor.set_selections(selections, cx);
}

fn paste_ranges(text: &str, count: usize) -> Vec<Range<usize>> {
    let mut start = 0;
    let lines = text
        .split_terminator('\n')
        .take(count + 1)
        .map(|line| {
            let len = line.strip_suffix('\r').unwrap_or(line).len();
            let range = start..start + len;
            start += line.len() + 1;
            range
        })
        .collect::<Vec<_>>();
    if lines.len() == count {
        lines
    } else {
        vec![0..text.len(); count]
    }
}

fn paste_range(
    editor: &mut TextareaState,
    content: &InputContent,
    source: Range<usize>,
    window: &mut Window,
    cx: &mut Context<TextareaState>,
) {
    let mut offset = source.start;
    for span in selected_tokens(content, &source) {
        let range = span.range();
        if offset < range.start || !editor.selected_range().is_empty() {
            editor.replace(&content.text()[offset..range.start], window, cx);
        }
        replace_token(editor, span.token().clone(), window, cx);
        offset = range.end;
    }
    if offset < source.end || !editor.selected_range().is_empty() {
        editor.replace(&content.text()[offset..source.end], window, cx);
    }
}

fn replace_token(
    editor: &mut TextareaState,
    token: InlineToken,
    window: &mut Window,
    cx: &mut Context<TextareaState>,
) {
    let markup = token.id().clone();
    if editor.replace_with_token(token, window, cx).is_err() {
        editor.replace(markup, window, cx);
    }
}

pub(crate) fn insert(
    editor: &mut TextareaState,
    source: String,
    window: &mut Window,
    cx: &mut Context<TextareaState>,
) {
    let markup = source.trim_end();
    let Some(body) = QuotedPrompt::quote_body(markup) else {
        editor.replace(source, window, cx);
        return;
    };
    let current = editor.value();
    let pos = editor.selected_range().end;
    let left = current[..pos]
        .chars()
        .next_back()
        .is_some_and(|c| !c.is_whitespace());
    let right = current[pos..]
        .chars()
        .next()
        .is_none_or(|c| !c.is_whitespace());
    editor.begin_undo_group();
    editor.set_selected_range(pos..pos, cx);
    if left {
        editor.insert(" ", window, cx);
    }
    replace_token(editor, badge(markup, body), window, cx);
    if right {
        editor.insert(" ", window, cx);
    }
    editor.end_undo_group();
}

#[cfg(test)]
mod tests;
