use super::*;
use crate::{
    QuotedPrompt,
    api::Item,
    find_index::plain_text,
    model::{History, Turn},
    rows::{Disclosure, Kind, timeline},
    tests::{assistant, page},
};
use serde_json::json;
use std::sync::Arc;

#[test]
fn only_a_drag_or_visible_selection_controls_block_redirecting_typing() {
    let anchor = Endpoint::new(0, "row", 0, "selected");
    let mut selection = Selection {
        anchor: Some(anchor.clone()),
        extent: Some(Extent::between(
            anchor,
            Endpoint::new(0, "row", 8, "selected"),
        )),
        ..Selection::default()
    };
    assert!(selection.interacting());
    selection.anchor = None;
    selection.button = Some(point(px(10.), px(10.)));
    assert!(selection.interacting());
    selection.did_scroll();
    assert!(!selection.interacting());
    assert!(selection.extent.is_some());
    selection.extent = Some(Extent::All);
    assert!(!selection.interacting());
}

#[test]
fn add_button_centers_on_the_pointer_and_flips_inside_the_viewport() {
    let viewport = Bounds::new(point(px(100.), px(50.)), gpui::size(px(600.), px(800.)));
    let caret = |top| Bounds::new(point(px(140.), px(top)), gpui::size(px(1.), px(20.)));
    assert_eq!(
        button_origin(viewport, caret(270.), px(310.)),
        point(px(210. - BUTTON_WIDTH / 2.), px(186.))
    );
    assert_eq!(
        button_origin(viewport, caret(60.), px(695.)),
        point(px(596. - BUTTON_WIDTH), px(36.))
    );
}

#[test]
fn empty_or_whitespace_only_selections_cannot_create_a_quote() {
    let mut history = History::default();
    history.snapshot(page(vec![
        json!({"id":"u","sequence":0,"role":"user","text":"before  after","revision":1,"hasDetails":false,"isGenerating":false}),
    ], 0, None));
    let rows = timeline(&history, &Disclosure::default());
    let point = |offset| Endpoint::new(0, rows[0].id(), offset, "before  after");
    for end in [6, 8] {
        let extent = Extent::between(point(6), point(end));
        assert!(transcript_text(&rows, &extent).is_none());
    }
    let extent = Extent::between(point(6), point(9));
    assert_eq!(transcript_text(&rows, &extent).unwrap().prompt.text, "  a");
}

#[test]
fn reverse_drag_keeps_unicode_endpoints_and_remaps_after_history_prepend() {
    let mut history = History::default();
    let replies = (1..=102)
        .map(|index| {
            let mut item = assistant(&format!("m{index}"), index);
            item["text"] = format!("**Reply {index}**").into();
            item["isGenerating"] = false.into();
            item
        })
        .collect();
    history.snapshot(page(replies, 0, Some("older")));
    let lines = timeline(&history, &Disclosure::default());
    let endpoint = |source: &str, offset, text: &str| {
        let index = lines
            .iter()
            .position(|line| line.message().is_some_and(|r| r.text() == Some(source)))
            .unwrap();
        Endpoint::new(index, lines[index].id(), offset, text)
    };
    let mut span = Extent::between(
        endpoint("**Reply 102**", "end🦐".len(), "end🦐 extra\n"),
        endpoint("**Reply 1**", 5, "skip 🦐start\n"),
    );
    let selected = transcript_text(&lines, &span).unwrap();
    assert_eq!(selected.message, "M1");
    assert!(
        selected
            .prompt
            .text
            .starts_with("🦐start\n\nReply 2\n\nReply 3")
    );
    assert!(selected.prompt.text.ends_with("Reply 101\n\nend🦐"));
    assert_eq!(selected.prompt.text.split("\n\n").count(), 102);
    history.prepend(page(
        vec![json!({
            "id":"u","sequence":0,"text":"outside","role":"user","revision":1,
            "hasDetails":false,"isGenerating":false
        })],
        0,
        Some("more"),
    ));
    let next = timeline(&history, &Disclosure::default());
    assert!(span.remap(&next));
    assert_eq!(
        transcript_text(&next, &span).unwrap().prompt.text,
        selected.prompt.text
    );
    let anchor = span.clone().into_anchor(&next).unwrap();
    let index = next
        .iter()
        .position(|line| line.id() == lines.last().unwrap().id())
        .unwrap();
    let focus = Endpoint::new(index, next[index].id(), 0, "end🦐 extra\n");
    let extended = Extent::between(anchor, focus);
    assert_eq!(
        transcript_text(&next, &extended).unwrap().prompt.text,
        "end🦐"
    );
    assert!(!span.remap(&next[0..1]));
}

#[test]
fn dragging_back_into_the_anchor_row_copies_only_the_selected_characters() {
    let hit = |offset| Endpoint::new(3, "m", offset, "x🦐word");
    let span = Extent::between(hit(5), hit(1));
    assert_eq!(span.endpoint_text(3), Some("🦐"));
    assert!(span.range(2).is_none());
    assert!(span.range(4).is_none());
    assert!(Extent::between(hit(5), hit(5)).range(3).is_none());
}

#[test]
fn projected_selection_keeps_table_columns_markers_and_block_boundaries() {
    let text = "### Summary

| Name | Preview | Count |
| --- | --- | --- |
| [Docs](https://example.org) | ![🦐][shot] | 4 |
| Other | | 2 |

- [x] done
- [ ] pending
  - next

3. last

[shot]: https://example.org/shot.png";
    assert_eq!(
        plain_text(text),
        "Summary

Name	Preview	Count
Docs	🦐	4
Other		2

☑	done

☐	pending

◦	next

3.	last"
    );
}

#[test]
fn select_all_includes_unmounted_replies_and_anchors_at_first_user_message() {
    let mut items = vec![
        json!({"id":"u","role":"user","sequence":0,"revision":1,"messageId":"message-a","text":"**literal** <codevisor-quote role=\"assistant\" message=\"abc\">prior</codevisor-quote>","hasDetails":false,"isGenerating":false}),
    ];
    for i in 1..=120 {
        let mut reply = assistant(&format!("a{i}"), i);
        reply["text"] = format!("**Result {i}** [docs](https://example.org) 🦐").into();
        reply["isGenerating"] = false.into();
        items.push(reply);
    }
    let mut history = History::default();
    history.snapshot(page(items, 0, None));
    let rows = timeline(&history, &Disclosure::default());
    let selection = transcript_text(&rows, &Extent::All).unwrap();
    assert_eq!(selection.message, "MESSAGE-A");
    assert_eq!(selection.role, "user");
    assert!(
        selection
            .prompt
            .text
            .starts_with("**literal** “prior”\n\nResult 1 docs 🦐\n\nResult 2 docs 🦐")
    );
    assert!(selection.prompt.text.ends_with("Result 120 docs 🦐"));
    assert_eq!(selection.prompt.text.split("\n\n").count(), 121);
    assert_eq!(
        copied_quotes(&selection),
        [r#"<codevisor-quote role="assistant" message="abc">prior</codevisor-quote>"#]
    );
    let anchor = Extent::All.into_anchor(&rows).unwrap();
    let focus = Endpoint::new(0, rows[0].id(), 3, "**literal** “prior”");
    let shortened = Extent::between(anchor, focus);
    assert_eq!(
        transcript_text(&rows, &shortened).unwrap().prompt.text,
        "**l"
    );
}

fn messages(texts: &[&str]) -> Vec<Line> {
    let items = texts
        .iter()
        .enumerate()
        .map(|(index, text)| {
            json!({"id":format!("u{index}"),"role":"user","sequence":index,"revision":1,
            "text":text,"hasDetails":false,"isGenerating":false})
        })
        .collect();
    let mut history = History::default();
    history.snapshot(page(items, 0, None));
    timeline(&history, &Disclosure::default())
}

fn copied_quotes(selection: &Excerpt) -> Vec<String> {
    let item = selection.prompt.clipboard_item();
    let Some(pasted) = QuotedPrompt::from_clipboard(&item) else {
        return Vec::new();
    };
    let mut quotes = Vec::new();
    pasted.parts(|_, markup| {
        if let Some(markup) = markup {
            quotes.push(markup.to_owned());
        }
    });
    quotes
}

#[test]
fn message_copy_preserves_user_links_but_never_infers_them_from_responses_or_bot_messages() {
    let markup = "<codevisor-quote sent=\"2025-01-02T03:04:05Z\" message=\"a&amp;b\" role=\"assistant\">\nfirst\nsecond\n</codevisor-quote>";
    let source = format!("ask {markup} 🦐");
    let mut lines = messages(&[&source]);
    let user = Excerpt::message(lines[0].message().unwrap());
    assert_eq!(
        user.prompt.clipboard_item().text().as_deref(),
        Some("ask “first\nsecond” 🦐")
    );
    assert_eq!(copied_quotes(&user), [markup]);

    let Line::Message(row) = &mut lines[0] else {
        unreachable!()
    };
    row.turn = Arc::new(Turn::bot_message(row.turn.item.clone(), None));
    assert!(copied_quotes(&Excerpt::message(row)).is_empty());
    assert!(copied_quotes(&transcript_text(&lines, &Extent::All).unwrap()).is_empty());

    let history = History {
        turns: vec![Arc::new(Turn::new(Item {
            id: "answer".into(),
            role: "assistant".into(),
            text: source.clone(),
            ..Item::default()
        }))],
        ..History::default()
    };
    let rows = timeline(&history, &Disclosure::default());
    let reply = rows
        .iter()
        .filter_map(Line::message)
        .find(|row| matches!(row.kind, Kind::Fragment(..)))
        .unwrap();
    let copied = Excerpt::message(reply);
    assert_eq!(copied.prompt.text, source);
    assert!(copied_quotes(&copied).is_empty());
}

#[test]
fn reverse_selection_keeps_only_whole_labels_even_when_both_snippets_and_literal_text_match() {
    let prefix = "🦐".repeat(80);
    let first =
        format!(r#"<codevisor-quote role="user" message="a">{prefix} left</codevisor-quote>"#);
    let second = format!(
        "<codevisor-quote role=\"assistant\" message=\"b\">{prefix}\nright</codevisor-quote>"
    );
    let label = format!("“{prefix}…”");
    let source = format!("{label} {first} {second} end");
    let rows = messages(&[&source]);
    let rendered = format!("{label} {label} {label} end\n");
    let select = |range: std::ops::Range<usize>| {
        let point = |offset| Endpoint::new(0, rows[0].id(), offset, &rendered);
        let extent = Extent::between(point(range.end), point(range.start));
        transcript_text(&rows, &extent).unwrap()
    };
    assert!(copied_quotes(&select(0..label.len())).is_empty());
    let start = label.len() + 1;
    let end = rendered.len() - " end\n".len();
    let partial = select(start..start + label.len() - '”'.len_utf8());
    assert_eq!(partial.prompt.text, format!("“{prefix}…"));
    assert!(copied_quotes(&partial).is_empty());
    let included = select(start + '“'.len_utf8()..end);
    assert_eq!(
        included.prompt.text,
        format!("{prefix}…” “{prefix}\nright”")
    );
    assert_eq!(copied_quotes(&included), [second]);
}

#[test]
fn spanning_offscreen_rows_keeps_quotes_in_order_and_leaves_a_stale_endpoint_plain() {
    let a = r#"<codevisor-quote role="user" message="1">a    b</codevisor-quote>"#;
    let b = r#"<codevisor-quote role="user" message="2">middle</codevisor-quote>"#;
    let c = r#"<codevisor-quote role="user" message="3">end</codevisor-quote>"#;
    let rows = messages(&[&format!("skip {a}"), b, &format!("{c} extra")]);
    let extent = Extent::between(
        Endpoint::new(0, rows[0].id(), "skip ".len(), "skip “a b”\n"),
        Endpoint::new(2, rows[2].id(), "“old”".len(), "“old” extra\n"),
    );
    let selection = transcript_text(&rows, &extent).unwrap();
    assert_eq!(selection.prompt.text, "“a    b”\n\n“middle”\n\n“old”");
    assert_eq!(copied_quotes(&selection), [a, b]);
}

#[test]
fn mounted_copy_requires_all_document_fragments_to_agree_with_the_window_selection() {
    let tag = r#"<codevisor-quote role="assistant" message="one">first  line</codevisor-quote>"#;
    let rows = messages(&[tag, "last"]);
    let copy = |text| {
        let parts = [
            (
                rows[0].message().unwrap(),
                "“first line”\n".to_owned(),
                Some(QuotedPrompt::from_prompt(&format!("{tag}\n"))),
            ),
            (rows[1].message().unwrap(), "last".to_owned(), None),
        ];
        super::text::mounted_text(parts.into_iter(), text).unwrap()
    };
    let linked = copy("“first line”\n\nlast");
    assert_eq!(linked.prompt.text, "“first  line”\n\nlast");
    assert_eq!(copied_quotes(&linked), [tag]);
    for value in [
        "other\n“first line”\n\nlast",
        "“first line”\n\nlast\nextra",
        "“first line”",
    ] {
        let fallback = copy(value);
        assert_eq!(fallback.prompt.text, value);
        assert!(copied_quotes(&fallback).is_empty());
    }
}
