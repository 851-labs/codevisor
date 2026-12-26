use super::*;
use crate::tests::page;
use serde_json::json;

fn capture(entries: Vec<Item>) -> Snapshot {
    let mut latest = page(Vec::new(), 50, None);
    latest.items = entries;
    Snapshot::capture(&latest)
}

fn message(id: &str, role: &str, text: &str) -> Item {
    Item {
        id: id.into(),
        role: role.into(),
        text: text.into(),
        session_id: "chat".into(),
        ..Item::default()
    }
}

fn referenced() -> Snapshot {
    capture(vec![
        message("first", "assistant", "Line one.\n\n**Blue** 🦀 here."),
        message(
            "second",
            "user",
            r#"See <codevisor-quote role="assistant" message="FIRST">Blue 🦀</codevisor-quote> now."#,
        ),
    ])
}

#[test]
fn saved_quotes_reveal_the_rendered_unicode_passage_by_local_index() {
    let bytes = serde_json::to_vec(&referenced()).unwrap();
    let saved: Snapshot = serde_json::from_slice(&bytes).unwrap();
    assert!(saved.is_valid());
    let source = &saved.messages[0];
    let reply = &saved.messages[1];
    let link = &reply.links[0];
    assert_eq!(link.target, 0);
    assert_eq!(&reply.text[link.label.clone()], "“Blue 🦀”");
    assert_eq!(&source.text[link.passage.clone().unwrap()], "Blue 🦀");
}

#[test]
fn multiple_quotes_retain_visible_labels_without_saving_markup_or_raw_message_aliases() {
    let mut prompt = message("first", "user", "my message");
    prompt.message_id = Some("sent-id".into());
    let quote = format!(
        r#"<codevisor-quote role="user" message="sent-id">{}hidden</codevisor-quote>"#,
        "X".repeat(80)
    );
    let saved = capture(vec![
        prompt,
        message("second", "assistant", "answer here"),
        message(
            "third",
            "user",
            &format!(
                r#"{quote} and <codevisor-quote role="assistant" message="second">answer</codevisor-quote>"#
            ),
        ),
    ]);
    let links = &saved.messages[2].links;
    assert_eq!(links.len(), 2);
    assert_eq!((links[0].target, links[1].target), (0, 1));
    assert!(links[0].passage.is_none());
    let json = serde_json::to_string(&saved).unwrap();
    assert!(
        !json.contains("hidden") && !json.contains("sent-id") && !json.contains("<codevisor-quote")
    );
    assert!(saved.is_valid());
}

#[test]
fn absent_ambiguous_future_and_cross_session_sources_stay_plain() {
    let quote = message(
        "reply",
        "user",
        r#"<codevisor-quote role="assistant" message="first">content</codevisor-quote>"#,
    );
    let answer = message("first", "assistant", "content");
    let mut other = answer.clone();
    other.session_id = "other".into();
    for before in [
        vec![],
        vec![answer.clone(), answer.clone()],
        vec![other],
        vec![message("first", "user", "content")],
        vec![Item {
            is_generating: true,
            ..answer.clone()
        }],
    ] {
        let saved = capture([before, vec![quote.clone()]].concat());
        assert!(saved.messages.last().unwrap().links.is_empty());
    }
    assert!(capture(vec![quote, answer]).messages[0].links.is_empty());
}

#[test]
fn saved_link_ranges_must_be_ordered_bounded_visible_utf8_in_earlier_messages() {
    let valid = serde_json::to_value(referenced()).unwrap();
    for (field, value) in [
        ("target", json!(1)),
        ("target", json!(999)),
        ("label", json!({"start":5,"end":7})),
        ("passage", json!({"start":9,"end":99})),
    ] {
        let mut changed = valid.clone();
        changed["messages"][1]["links"][0][field] = value;
        assert!(
            !serde_json::from_value::<Snapshot>(changed)
                .unwrap()
                .is_valid()
        );
    }
    let mut duplicate = valid.clone();
    let link = duplicate["messages"][1]["links"][0].clone();
    duplicate["messages"][1]["links"] = json!([link, link]);
    assert!(
        !serde_json::from_value::<Snapshot>(duplicate)
            .unwrap()
            .is_valid()
    );
    let mut legacy = valid;
    legacy["messages"][1]
        .as_object_mut()
        .unwrap()
        .remove("links");
    let legacy = serde_json::from_value::<Snapshot>(legacy).unwrap();
    assert!(legacy.is_valid() && legacy.messages[1].links.is_empty());
}

#[test]
fn truncated_or_excess_links_never_expand_the_snapshot_budget() {
    let quote = r#"<codevisor-quote role="assistant" message="first">yes</codevisor-quote>"#;
    for text in [
        quote.repeat(700),
        format!("{}{quote}", "a".repeat(MAX_MESSAGE_BYTES - 5)),
    ] {
        let saved = capture(vec![
            message("first", "assistant", "yes"),
            message("reply", "user", &text),
        ]);
        assert!(saved.is_valid());
        assert!(saved.messages[1].links.len() <= MAX_LINKS);
        assert!(saved.messages[1].size() <= MAX_MESSAGE_BYTES);
    }
}
