use super::*;
use crate::{
    api::Item,
    model::{History, Turn},
    rows::{Disclosure, Kind as RowKind, Line, bot_timeline, timeline},
};

fn message(id: &str, origin: Option<&str>, text: &str) -> Item {
    Item {
        id: id.into(),
        role: "user".into(),
        origin: origin.map(str::to_owned),
        text: text.into(),
        ..Item::default()
    }
}

fn history(items: Vec<Item>) -> History {
    History {
        turns: items
            .into_iter()
            .map(|item| Arc::new(Turn::new(item)))
            .collect(),
        ..History::default()
    }
}

fn marker(line: &Line) -> &Arc<EventMarker> {
    let RowKind::Event(marker) = &line.message().unwrap().kind else {
        panic!("expected event")
    };
    marker
}

#[test]
fn only_marked_prompts_and_agent_senders_become_events_and_forks_win() {
    let text = r#"<codevisor-event type="session.restarted">Restart</codevisor-event>"#;
    let sender = |mut item: Item| {
        item.sent_by_agent_id = Some("other".into());
        item.sent_by_agent_machine_id = Some("remote".into());
        item
    };
    let history = history(vec![
        message("user", None, text),
        sender(message("fork", Some("fork"), "Forked from project")),
        sender(message("agent", None, text)),
        message("event", Some("event"), text),
    ]);
    let lines = timeline(&history, &Disclosure::default());
    assert_eq!(
        lines.iter().map(Line::id).collect::<Vec<_>>(),
        ["user:user", "fork:fork", "agent:event", "event:event"]
    );
    assert_eq!(lines[0].message().unwrap().text(), Some(text));
    assert_eq!(lines[1].message().unwrap().kind, RowKind::Fork);
    assert!(
        lines[1..]
            .iter()
            .all(|line| line.message().unwrap().text().is_none())
    );
    let agent = marker(&lines[2]);
    assert_eq!(agent.body(), text);
    assert_eq!(agent.events[0].get("fromMachineId"), Some("remote"));
    assert_eq!(
        Summary::new(agent, false).sentence(),
        "Agent sent a message"
    );
    assert_eq!(
        Summary::new(marker(&lines[3]), false).sentence(),
        "Codevisor restarted"
    );
    assert!(Arc::ptr_eq(
        marker(&lines[3]),
        history.turns[3].event.as_ref().unwrap()
    ));
}

#[test]
fn event_summary_uses_the_first_block_and_the_popover_keeps_the_whole_batch() {
    let input = r#"<codevisor-event type="plugin.event" eventTitle="fallback" label="A &amp; &quot;B&quot; &lt; C">
      first <\/tag>
    </codevisor-event>
    <codevisor-event type="harness.task_finished" state="failed"> second </codevisor-event>"#;
    let batch = EventMarker::from_item(&message("a", Some("event"), input)).unwrap();
    assert_eq!(Summary::new(&batch, false).sentence(), "A & \"B\" < C");
    assert_eq!(batch.body(), "first </tag>\n\nsecond");
    assert_eq!(
        Summary::single(&batch.events[1]).sentence(),
        "Background task failed"
    );
    let unknown = EventMarker::from_item(&message("b", Some("event"), "  details  ")).unwrap();
    assert_eq!(Summary::new(&unknown, false).sentence(), "Codevisor event");
    assert_eq!(unknown.body(), "details");
}

#[test]
fn bot_rows_filter_statuses_and_group_only_adjacent_messages_in_the_same_thread() {
    let thread = |id: &str, thread: &str| {
        message(
            id,
            Some("event"),
            &format!(
                r#"<codevisor-event type="thread.message" name="Builder" threadId="{thread}" to="peer">{id}</codevisor-event>"#
            ),
        )
    };
    let hidden = r#"<codevisor-event type="session.waiting_for_user" kind="planApproval">plan</codevisor-event>"#;
    let mut history = history(vec![
        thread("a", "1"),
        message("status", Some("event"), hidden),
        thread("b", "1"),
        thread("c", "2"),
        message("d", None, "break"),
        thread("e", "2"),
    ]);
    let regular = timeline(&history, &Disclosure::default());
    assert_eq!(regular.len(), 6);
    assert_eq!(
        Summary::new(marker(&regular[0]), false).sentence(),
        "Sent a message to Builder"
    );
    assert_eq!(
        Summary::new(marker(&regular[1]), false).sentence(),
        "Agent proposed a plan"
    );
    let mut delivered = message("d", None, "break");
    delivered.started_at = Some("2026-01-01T00:00:00Z".into());
    for turn in &mut history.turns[..4] {
        Arc::make_mut(turn).item.started_at = Some("2025-12-31T23:59:59Z".into());
    }
    let messages = History {
        turns: vec![Arc::new(Turn::bot_message(delivered, None))],
        ..History::default()
    };
    let bot = bot_timeline(&messages, &history, &Disclosure::default(), true);
    assert_eq!(
        bot.iter().map(Line::id).collect::<Vec<_>>(),
        ["a:event", "c:event", "d:user", "e:event"]
    );
    assert_eq!(marker(&bot[0]).body(), "a\n\nb");
    assert_eq!(
        Summary::new(marker(&bot[0]), true).sentence(),
        "2 messages with Builder"
    );
    assert_eq!(
        Summary::new(marker(&bot[1]), true).sentence(),
        "1 message with Builder"
    );
    assert_eq!(marker(&regular[0]).body(), "a");
}
