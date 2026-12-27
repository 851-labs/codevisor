use super::*;
use crate::{
    api::Item,
    markdown::quote,
    model::{History, Turn},
    rows::{Disclosure, timeline},
};
use std::sync::Arc;

#[test]
fn literal_prompt_and_quote_badges_do_not_interpret_user_markdown() {
    let text =
        r#"**literal** <codevisor-quote message="m" role="assistant">[x](url)</codevisor-quote>"#;
    assert_eq!(
        prompt(text),
        r#"\*\*literal\*\* [![\[x\]\(url\)](codevisor-quote-badge)](codevisor-quote:0)"#
    );
    assert_eq!(readable(text), "**literal** “[x](url)”");
}

#[test]
fn sent_links_and_composer_tokens_recover_distinct_full_quotes_with_the_same_snippet() {
    let prefix = "🦐".repeat(80);
    let first = quote("assistant", "A&B\"C", &format!("{prefix} one"));
    let second = quote("assistant", "A&B\"C", &format!("{prefix} two"));
    let text = format!("Try {first}and {second}");
    let markdown = prompt(&text);
    assert_eq!(
        QuotedPrompt::displayed(&text)
            .matches(&format!("“{prefix}…”"))
            .count(),
        2
    );
    assert_eq!(markdown.matches(badge::BADGE).count(), 2);
    for (index, token) in [first, second].into_iter().enumerate() {
        let link = format!("{PREFIX}{index}");
        assert!(markdown.contains(&format!("]({link})")));
        let clicked = linked_markup(&text, &link).unwrap();
        assert_eq!(clicked, token.trim());
        let sent = Quote::parse(clicked).unwrap();
        assert_eq!(sent.text, Quote::parse(&token).unwrap().text);
        assert_eq!(sent.message, "A&B\"C");
    }
    assert!(linked_markup(&text, "codevisor-quote:2").is_none());
    assert!(linked_markup(&text, "https://example.org/").is_none());
}

#[test]
fn reveal_requires_one_complete_token_and_accepts_the_legacy_multiline_format() {
    for markup in [
        "unquoted",
        r#"<codevisor-quote role="system" message="a">body</codevisor-quote>"#,
        r#"<codevisor-quote role="user" message="">body</codevisor-quote>"#,
        r#"<codevisor-quote role="assistant" message="a"> </codevisor-quote>"#,
        r#"<codevisor-quote role="assistant" message="a">body"#,
        r#"prefix <codevisor-quote role="assistant" message="a">body</codevisor-quote>"#,
    ] {
        assert!(Quote::parse(markup).is_none(), "{markup}");
    }
    let token = "<codevisor-quote sent=\"2026-01-01T12:00:00Z\" message=\"a\" role=\"user\">\nfirst\nsecond\n</codevisor-quote>";
    assert_eq!(Quote::parse(token).unwrap().text, "first\nsecond");
}

#[test]
fn lookup_checks_the_role_uses_user_message_ids_and_skips_markers() {
    let item = |role: &str, id: &str, origin: Option<&str>| {
        Arc::new(Turn::new(Item {
            role: role.into(),
            id: id.into(),
            message_id: Some("sender".into()),
            text: "brave new world".into(),
            origin: origin.map(str::to_owned),
            ..Item::default()
        }))
    };
    let history = History {
        turns: vec![
            item("user", "marker", Some("event")),
            item("user", "fork", Some("fork")),
            item("assistant", "sender", None),
            item("user", "row", None),
        ],
        ..History::default()
    };
    let rows = timeline(&history, &Disclosure::default());
    let target = Quote::parse(&quote("user", "SENDER", "brave")).unwrap();
    let owner = history.turns.iter().find(|turn| target.owns(turn)).unwrap();
    assert_eq!(owner.item.id, "row");
    let sources = |role, id| {
        let target = Quote::parse(&quote(role, id, "brave")).unwrap();
        rows.iter()
            .filter_map(surface)
            .filter(|row| target.owns(&row.turn))
            .map(|row| row.turn.item.id.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(sources("assistant", "SENDER"), ["sender"]);
    assert_eq!(sources("user", "SENDER"), ["row"]);
    assert_eq!(sources("user", "row"), ["row"]);
    assert!(sources("user", "marker").is_empty());
}

#[test]
fn exact_matches_win_over_folded_ones_and_ranges_stay_on_utf8_boundaries() {
    let mut document = Document::default();
    let text = "brave   🦐\n\ncafé brave 🦐 end\n";
    document.push("reply", text);
    let hits = document.locate("brave 🦐");
    let start = text.rfind("brave").unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].range, start..start + "brave 🦐".len());
    assert!(hits[0].valid(text));
    assert!(!hits[0].valid("different text"));
    assert!(document.locate("  ").is_empty());
    assert!(document.locate("unrelated").is_empty());
}

#[test]
fn folded_whitespace_and_cross_row_quotes_map_back_to_each_rendered_substring() {
    let mut document = Document::default();
    let first = "intro 🌱 first\u{a0} \tline\n";
    let next = "second  line 🦐 extra\n";
    document.push("one", first);
    document.push("empty", "");
    let target = " first line\nsecond line 🦐 ";
    assert_eq!(document.begin_continuation(target), "secondline🦐".len());
    document.push("two", next);
    let hits = document.locate(target);
    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0].row, "one");
    assert_eq!(&first[hits[0].range.clone()], "first\u{a0} \tline");
    assert_eq!(hits[1].row, "two");
    assert_eq!(&next[hits[1].range.clone()], "second  line 🦐");
    assert!(document.locate("second  line").is_empty());
}

#[test]
fn quote_titles_end_at_whole_graphemes_and_drop_space_before_the_ellipsis() {
    let title = "👩🏽‍💻".repeat(79);
    let tag = quote("assistant", "a", &format!("{title} e\u{301}x"));
    assert_eq!(QuotedPrompt::displayed(tag.trim()), format!("“{title}…”"));
    let tag = quote("assistant", "a", &format!("{title}e\u{301}x"));
    assert_eq!(
        QuotedPrompt::displayed(tag.trim()),
        format!("“{title}e\u{301}…”")
    );
}
