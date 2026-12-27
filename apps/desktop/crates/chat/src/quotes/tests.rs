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
    let before = "Skip <codevisor-quote role=\"user\" message=\"old\">earlier</codevisor-quote> ";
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
    let markup = "<codevisor-quote role=\"assistant\" message=\"1\">one\r\ntwo</codevisor-quote>";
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

#[test]
fn recovering_an_opening_draft_keeps_explicit_quotes_and_literal_markup_separate() {
    let tag = r#"<codevisor-quote role="user" message="a">hello</codevisor-quote>"#;
    let actual = QuoteLinks::default();
    let literal = QuoteLinks(Some(Vec::new()));
    let (body, links) = QuoteLinks::join([
        ("", &actual),
        ("🦞", &actual),
        (tag, &literal),
        (tag, &actual),
        ("第三", &actual),
    ]);
    assert_eq!(body, format!("🦞\n\n{tag}\n\n{tag}\n\n第三"));
    let restored = links.restore(body.clone());
    assert_eq!(restored.tokens().len(), 1);
    assert!(restored.text().contains(tag));
    assert_eq!(expand(&restored), body);
}

#[test]
fn opening_message_keeps_paragraphs_and_long_indented_lines() {
    let text = format!(
        "  Work on this\n\n    {}\n\nLast line  ",
        "α 🦐".repeat(111)
    );
    let message = editor_message(&InputContent::new(text.clone()));
    assert_eq!(message.text(), text);
    assert!(!message.has_quotes());
}

#[test]
fn opening_message_preserves_only_editor_tokens_as_linked_quotes() {
    let tag = "<codevisor-quote role=\"assistant\" message=\"id\">Title</codevisor-quote>";
    let mut original = QuotedPrompt::default();
    original.push_str(tag);
    original.push_str("\n\n");
    original.push_quote(tag).unwrap();
    let content = pasted_content(&original.clipboard_item()).unwrap();
    let message = editor_message(&content);
    assert_eq!(message.text(), original.text());
    let pasted = pasted_content(&message.clipboard_item()).unwrap();
    assert_eq!(pasted.tokens().len(), 1);
    assert_eq!(expand(&pasted), format!("{tag}\n\n{tag}"));
}
