use gpui::{Context, Window};
use gpui_component::input::{InlineToken, InputContent, TextareaState};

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
    let mut prompt = String::new();
    let mut offset = 0;
    for span in content.tokens() {
        let range = span.range();
        prompt.push_str(&content.text()[offset..range.start]);
        prompt.push_str(span.token().id());
        offset = range.end;
    }
    prompt.push_str(&content.text()[offset..]);
    prompt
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
    let pos = editor.selected_range().start;
    let left = current[..pos]
        .chars()
        .next_back()
        .is_some_and(|c| !c.is_whitespace());
    let right = current[pos..]
        .chars()
        .next()
        .is_none_or(|c| !c.is_whitespace());
    editor.set_selected_range(pos..pos, cx);
    if left {
        editor.insert(" ", window, cx);
    }
    if editor
        .replace_with_token(badge(markup, body), window, cx)
        .is_err()
    {
        editor.insert(markup.to_owned(), window, cx);
    }
    if right {
        editor.insert(" ", window, cx);
    }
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
}
