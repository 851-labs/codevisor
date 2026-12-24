use gpui::{
    App, ClipboardEntry, ClipboardItem, Context, Div, Entity, Focusable, Window, div, prelude::*,
};
use gpui_component::input::{Copy, Cut, InlineToken, InlineTokenSpan, InputContent, TextareaState};
use serde::{Deserialize, Serialize};
use std::ops::Range;

const OPEN: &str = "<codevisor-quote ";
const CLOSE: &str = "</codevisor-quote>";

fn parse(source: &str) -> Option<(&str, &str)> {
    let (header, tail) = source.strip_prefix(OPEN)?.split_once('>')?;
    let mut role = false;
    let mut message = false;
    let mut attrs = header;
    while !attrs.is_empty() {
        let (name, remaining) = attrs.split_once("=\"")?;
        let (value, rest) = remaining.split_once('"')?;
        match name {
            "role" => role = matches!(value, "assistant" | "user"),
            "message" => message = !value.is_empty(),
            "sent" => {}
            _ => return None,
        }
        attrs = rest.strip_prefix(' ').unwrap_or(rest);
    }
    if !role || !message {
        return None;
    }
    let (body, rest) = tail.split_once(CLOSE)?;
    Some((&source[..source.len() - rest.len()], body))
}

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

pub(crate) fn restore(source: String) -> InputContent {
    if !source.contains(OPEN) {
        return InputContent::new(source);
    }
    let mut text = String::new();
    let mut rest = source.as_str();
    let mut spans = Vec::new();
    while let Some(index) = rest.find(OPEN) {
        text.push_str(&rest[..index]);
        rest = &rest[index..];
        let Some((markup, body)) = parse(rest) else {
            text.push_str(OPEN);
            rest = &rest[OPEN.len()..];
            continue;
        };
        let token = badge(markup, body);
        let start = text.len();
        text.push_str(token.text());
        spans.push((start..text.len(), token));
        rest = &rest[markup.len()..];
    }
    text.push_str(rest);
    let mut content = InputContent::new(text);
    for (span, token) in spans {
        let Ok(next) = content.with_token(span, token) else {
            return InputContent::new(source);
        };
        content = next;
    }
    content
}

pub(crate) fn prompt(editor: &TextareaState) -> String {
    if editor.tokens().is_empty() {
        return editor.text().to_string();
    }
    expand(&editor.content())
}

fn expand(content: &InputContent) -> String {
    render_range(content, 0..content.text().len(), String::push_str)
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

fn render_range(
    content: &InputContent,
    selection: Range<usize>,
    quote: impl Fn(&mut String, &str),
) -> String {
    let mut prompt = String::new();
    let mut offset = selection.start;
    for span in selected_tokens(content, &selection) {
        let range = span.range();
        prompt.push_str(&content.text()[offset..range.start]);
        quote(&mut prompt, span.token().id());
        offset = range.end;
    }
    prompt.push_str(&content.text()[offset..selection.end]);
    prompt
}

fn readable(text: &mut String, markup: &str) {
    let Some((_, body)) = parse(markup) else {
        return text.push_str(markup);
    };
    text.push('“');
    text.push_str(body.trim_matches('\n'));
    text.push('”');
}

#[derive(Serialize, Deserialize)]
struct CopiedPrompt {
    codevisor_quoted_prompt: String,
}

fn clipboard_item(content: &InputContent, selections: &[Range<usize>]) -> Option<ClipboardItem> {
    if selections
        .iter()
        .all(|range| selected_tokens(content, range).is_empty())
    {
        return None;
    }
    let render = |quote: fn(&mut String, &str)| {
        selections
            .iter()
            .map(|range| render_range(content, range.clone(), quote))
            .collect::<Vec<_>>()
            .join("\n")
    };
    Some(ClipboardItem::new_string_with_json_metadata(
        render(readable),
        CopiedPrompt {
            codevisor_quoted_prompt: render(String::push_str),
        },
    ))
}

fn pasted_content(item: &ClipboardItem) -> Option<InputContent> {
    let [ClipboardEntry::String(text)] = item.entries() else {
        return None;
    };
    let copied: CopiedPrompt = text.metadata_json()?;
    let content = restore(copied.codevisor_quoted_prompt);
    if content.tokens().is_empty() {
        return None;
    }
    let visible = render_range(&content, 0..content.text().len(), readable);
    let plain = text.text().as_str();
    if visible == plain || (visible.contains("\r\n") && visible.replace("\r\n", "\n") == plain) {
        Some(content)
    } else {
        None
    }
}

pub(crate) fn clipboard(editor: &Entity<TextareaState>) -> Div {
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
        || state.tokens().is_empty()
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
    selections.sort_by_key(|range| range.start);
    let Some(item) = clipboard_item(&state.content(), &selections) else {
        return;
    };
    cx.write_to_clipboard(item);
    if cut {
        editor.update(cx, |editor, cx| editor.replace("", window, cx));
    }
    cx.stop_propagation();
}

pub(crate) fn paste(
    editor: &Entity<TextareaState>,
    item: &ClipboardItem,
    window: &mut Window,
    cx: &mut App,
) -> bool {
    let state = editor.read(cx);
    if !editor.focus_handle(cx).is_focused(window) || !state.is_editable() || state.is_composing() {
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
    let Some((markup, body)) =
        parse(&source).filter(|(tag, _)| tag.len() == source.trim_end().len())
    else {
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
mod tests {
    use super::*;

    #[test]
    fn multiline_quote_badges_retain_the_source_sent_to_the_session() {
        let text = "Try 🐚 <codevisor-quote role=\"assistant\" message=\"42\">a\n b</codevisor-quote> and <codevisor-quote role=\"user\" message=\"a&amp;b\">c</codevisor-quote>.";
        let content = restore(text.to_owned());
        assert_eq!(content.text().as_ref(), "Try 🐚 a b and c.");
        assert_eq!(content.tokens().len(), 2);
        assert_eq!(expand(&content), text);
    }

    #[test]
    fn invalid_or_incomplete_markup_remains_plain_text() {
        for source in [
            "<codevisor-quote role=\"user\">hello</codevisor-quote>",
            "<codevisor-quote role=\"assistant\" message=\"a\">no end",
            "<codevisor-quote role=\"system\" message=\"a\">bad</codevisor-quote>",
        ] {
            let content = restore(source.into());
            assert_eq!(content.text().as_ref(), source);
            assert!(content.tokens().is_empty());
        }
    }

    #[test]
    fn copying_a_selection_keeps_only_its_quotes_and_exposes_their_full_readable_text() {
        let before =
            "Skip <codevisor-quote role=\"user\" message=\"old\">earlier</codevisor-quote> ";
        let first = "<codevisor-quote role=\"assistant\" message=\"a&amp;b\" sent=\"2025-01-01T00:00:00Z\">one\ntwo</codevisor-quote>";
        let body = "🐚".repeat(85);
        let second =
            format!("<codevisor-quote role=\"user\" message=\"next\">{body}</codevisor-quote>");
        let selection = format!("🦐 {first} and {second}!");
        let content = restore(format!("{before}{selection} omitted"));
        let range = "Skip earlier ".len()..content.text().len() - " omitted".len();
        let item = clipboard_item(&content, &[range]).unwrap();

        assert_eq!(item.text().unwrap(), format!("🦐 “one\ntwo” and “{body}”!"));
        let pasted = pasted_content(&item).unwrap();
        assert_eq!(pasted.tokens().len(), 2);
        assert_eq!(pasted.tokens()[0].token().id().as_ref(), first);
        assert_eq!(pasted.tokens()[1].token().id().as_ref(), second);
        assert_eq!(expand(&pasted), selection);
    }

    #[test]
    fn separate_selections_preserve_duplicate_labels_and_exclude_the_gap() {
        let first = r#"<codevisor-quote role="user" message="1">same</codevisor-quote>"#;
        let second = r#"<codevisor-quote role="user" message="2">same</codevisor-quote>"#;
        let content = restore(format!("{first} omit {second}"));
        let item = clipboard_item(&content, &[0..4, 10..14]).unwrap();
        assert_eq!(item.text().as_deref(), Some("“same”\n“same”"));
        assert_eq!(
            expand(&pasted_content(&item).unwrap()),
            format!("{first}\n{second}")
        );
        assert!(clipboard_item(&content, std::slice::from_ref(&(4..10))).is_none());
    }

    #[test]
    fn windows_clipboard_line_endings_do_not_change_the_quote_source() {
        let markup =
            "<codevisor-quote role=\"assistant\" message=\"1\">one\r\ntwo</codevisor-quote>";
        let item = ClipboardItem::new_string_with_json_metadata(
            "“one\ntwo”".into(),
            serde_json::json!({ "codevisor_quoted_prompt": markup }),
        );
        let pasted = pasted_content(&item).unwrap();
        assert_eq!(pasted.text().as_ref(), "one two");
        assert_eq!(expand(&pasted), markup);
    }

    #[test]
    fn multiple_cursors_split_matching_lines_but_never_split_a_multiline_quote() {
        let tag = "<codevisor-quote role=\"user\" message=\"3\">a\nb</codevisor-quote>";
        let source = format!("🦐 {tag}\r\nsecond\n");
        let content = restore(source.clone());
        let chunks = |count| {
            paste_ranges(content.text(), count)
                .into_iter()
                .map(|range| render_range(&content, range, String::push_str))
                .collect::<Vec<_>>()
        };
        assert_eq!(chunks(2), [format!("🦐 {tag}"), "second".to_owned()]);
        assert_eq!(chunks(3), vec![source; 3]);
    }

    #[test]
    fn plain_text_and_unrelated_or_mismatched_metadata_stay_on_the_normal_paste_path() {
        let markup = r#"<codevisor-quote role="user" message="1">hidden</codevisor-quote>"#;
        for item in [
            ClipboardItem::new_string(markup.to_owned()),
            ClipboardItem::new_string_with_metadata("ordinary".into(), "other".into()),
            ClipboardItem::new_string_with_json_metadata(
                "visible".into(),
                serde_json::json!({ "codevisor_quoted_prompt": markup }),
            ),
        ] {
            assert!(pasted_content(&item).is_none());
        }
    }
}
