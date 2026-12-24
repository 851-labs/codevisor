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
    use gpui_component::menu::{ContextMenuExt, PopupMenuItem};
    use gpui_kit_assets::IconName;

    if source.is_empty() {
        return body.into_any_element();
    }
    body.context_menu(move |menu, _, _| {
        let source = source.clone();
        menu.item(
            PopupMenuItem::new("Copy")
                .icon(IconName::Copy)
                .on_click(move |_, _, cx| QuotedPrompt::from_prompt(&source).copy(cx)),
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
mod tests {
    use super::*;

    #[test]
    fn saved_ranges_distinguish_plain_markup_from_the_same_quote_across_restarts() {
        let tag = "<codevisor-quote role=\"assistant\" message=\"id\">大\n🦐</codevisor-quote>";
        let mut copied = QuotedPrompt::default();
        copied.push_str("🦞 ");
        copied.push_str(tag);
        copied.push_str(" then ");
        copied.push_quote(tag).unwrap();
        let editor = pasted_content(&copied.clipboard_item()).unwrap();
        let (source, links) = QuoteLinks::from_content(&editor);
        assert_eq!(source, format!("🦞 {tag} then {tag}"));
        let saved = serde_json::to_value(links).unwrap();
        let links: QuoteLinks = serde_json::from_value(saved).unwrap();
        let restored = links.restore(source.clone());
        assert_eq!(restored.text(), editor.text());
        assert_eq!(restored.tokens().len(), 1);
        assert_eq!(restored.tokens()[0].token().id(), tag);
        assert_eq!(expand(&restored), source);
        assert_eq!(QuoteLinks::default().restore(source).tokens().len(), 2);
    }

    #[test]
    fn stale_overlapping_and_invalid_quote_ranges_cannot_hide_text() {
        let tag = r#"<codevisor-quote role="user" message="1">body</codevisor-quote>"#;
        let source = format!("🦞{tag}");
        for ranges in [
            vec![],
            vec![4..source.len(), 4..source.len()],
            vec![4..source.len(), 0..4],
            vec![1..7, 8..10],
            vec![4..source.len(), source.len()..usize::MAX],
        ] {
            let restored = QuoteLinks(Some(ranges)).restore(source.clone());
            assert!(restored.tokens().is_empty());
            assert_eq!(restored.text().as_ref(), source);
        }
    }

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
        let item = copied_prompt(&content, &[range]).unwrap().clipboard_item();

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
        let item = copied_prompt(&content, &[0..4, 10..14])
            .unwrap()
            .clipboard_item();
        assert_eq!(item.text().as_deref(), Some("“same”\n“same”"));
        assert_eq!(
            expand(&pasted_content(&item).unwrap()),
            format!("{first}\n{second}")
        );
        assert!(copied_prompt(&content, std::slice::from_ref(&(4..10))).is_none());
    }

    #[test]
    fn transcript_copy_pastes_only_the_linked_passage_next_to_literal_markup() {
        let tag = "<codevisor-quote message=\"a&amp;b\" role=\"assistant\" sent=\"2026-01-02T03:04:05Z\">\nfirst\nsecond\n</codevisor-quote>";
        let literal = r#"<codevisor-quote role="user" message="raw">literal</codevisor-quote>"#;
        let mut prompt = QuotedPrompt::from_prompt(&format!("🦐 {tag}"));
        prompt.push_str(&format!("\n\n{literal}"));
        let item = prompt.clipboard_item();
        assert_eq!(
            item.text().unwrap(),
            format!("🦐 “first\nsecond”\n\n{literal}")
        );

        let content = pasted_content(&item).unwrap();
        assert_eq!(
            content.text().as_ref(),
            format!("🦐 first second\n\n{literal}")
        );
        assert_eq!(content.tokens().len(), 1);
        assert_eq!(content.tokens()[0].token().id().as_ref(), tag);
        assert_eq!(expand(&content), format!("🦐 {tag}\n\n{literal}"));

        let all = 0..content.text().len();
        let copied = copied_prompt(&content, &[all]).unwrap().clipboard_item();
        assert_eq!(pasted_content(&copied).unwrap(), content);
    }

    #[test]
    fn partial_badges_remain_literal_and_invalid_selections_do_not_copy_hidden_text() {
        let first = r#"<codevisor-quote role="assistant" message="a">red   crab</codevisor-quote>"#;
        let second = r#"<codevisor-quote role="user" message="b">lobster</codevisor-quote>"#;
        let content = restore(format!("🦐 {first} {second}"));
        let start = "🦐 red ".len();
        let end = content.text().len();
        let item = copied_prompt(&content, std::slice::from_ref(&(start..end)))
            .unwrap()
            .clipboard_item();
        assert_eq!(item.text().as_deref(), Some("crab “lobster”"));
        assert_eq!(
            expand(&pasted_content(&item).unwrap()),
            format!("crab {second}")
        );
        assert!(copied_prompt(&content, std::slice::from_ref(&(start..start + 4))).is_none());
        assert!(copied_prompt(&content, std::slice::from_ref(&(1..end))).is_none());
        assert!(copied_prompt(&content, &[0..end, start..end]).is_none());
        assert!(copied_prompt(&content, std::slice::from_ref(&(0..usize::MAX))).is_none());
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
                .map(|range| render_range(&content, range))
                .collect::<Vec<_>>()
        };
        assert_eq!(chunks(2), [format!("🦐 {tag}"), "second".to_owned()]);
        assert_eq!(chunks(3), vec![source; 3]);
    }

    #[test]
    fn plain_text_and_unrelated_or_mismatched_metadata_stay_on_the_normal_paste_path() {
        let markup = r#"<codevisor-quote role="user" message="1">hidden</codevisor-quote>"#;
        let mut mixed = QuotedPrompt::from_prompt(markup).clipboard_item();
        mixed
            .entries
            .push(gpui::ClipboardEntry::Image(gpui::Image::empty()));
        for item in [
            mixed,
            ClipboardItem::new_string(markup.to_owned()),
            ClipboardItem::new_string("“hidden”".to_owned()),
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
