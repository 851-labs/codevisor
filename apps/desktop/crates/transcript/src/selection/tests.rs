use super::*;
use crate::{
    model::History,
    rows::{Disclosure, timeline},
    tests::{assistant, page},
};
use serde_json::json;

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
    assert_eq!(transcript_text(&rows, &extent).unwrap().text, "  a");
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
    assert!(selected.text.starts_with("🦐start\n\nReply 2\n\nReply 3"));
    assert!(selected.text.ends_with("Reply 101\n\nend🦐"));
    assert_eq!(selected.text.split("\n\n").count(), 102);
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
    assert_eq!(transcript_text(&next, &span).unwrap().text, selected.text);
    let anchor = span.clone().into_anchor(&next).unwrap();
    let index = next
        .iter()
        .position(|line| line.id() == lines.last().unwrap().id())
        .unwrap();
    let focus = Endpoint::new(index, next[index].id(), 0, "end🦐 extra\n");
    let extended = Extent::between(anchor, focus);
    assert_eq!(transcript_text(&next, &extended).unwrap().text, "end🦐");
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
            .text
            .starts_with("**literal** “prior”\n\nResult 1 docs 🦐\n\nResult 2 docs 🦐")
    );
    assert!(selection.text.ends_with("Result 120 docs 🦐"));
    assert_eq!(selection.text.split("\n\n").count(), 121);
    let anchor = Extent::All.into_anchor(&rows).unwrap();
    let focus = Endpoint::new(0, rows[0].id(), 3, "**literal** “prior”");
    let shortened = Extent::between(anchor, focus);
    assert_eq!(transcript_text(&rows, &shortened).unwrap().text, "**l");
}
