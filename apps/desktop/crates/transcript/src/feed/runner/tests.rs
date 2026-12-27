use super::*;
use crate::feed::{Loaded, Request};
use crate::tests::{assistant, page};
use futures_util::StreamExt;
use serde_json::{Value, json};

#[test]
fn runner_history_keeps_inline_previews_without_offering_unavailable_details() {
    let page: Page = serde_json::from_value(json!({
        "eventCursor":42,"hasNewer":false,"hasMore":true,"nextBefore":"7",
        "setupActivities":[],"stateUpdates":[],
        "items":[
            {"id":"u","sessionId":"chat","role":"user","sequence":7,"revision":1,
             "messageId":"prompt","text":"Part","isGenerating":false,"hasDetails":false,
             "textResource":{"itemId":"u","entryKey":"message::prompt","fields":[
                {"name":"text","revision":0,"encoding":"text","sizeBytes":50000}]}},
            {"id":"a","sessionId":"chat","role":"assistant","sequence":8,"revision":3,
             "text":"Reply","planDocument":"Plan","isGenerating":false,"hasDetails":true,
             "textResource":{"itemId":"a","entryKey":"message::answer","fields":[
                {"name":"text","revision":39,"encoding":"text","sizeBytes":60000}]},
             "planResource":{"itemId":"a","entryKey":"plan","fields":[
                {"name":"text","revision":35,"encoding":"text","sizeBytes":55000}]}}
        ]
    }))
    .unwrap();
    let mut history = crate::model::History::default();
    history.snapshot(page.inline_only());
    assert_eq!(history.before.as_deref(), Some("7"));
    let prompt = &history.turns[0].item;
    assert_eq!(prompt.text, "Part");
    assert!(!prompt.text_resource.as_ref().unwrap().contains_text(prompt));
    let reply = &history.turns[1];
    assert_eq!(reply.response().unwrap().1.text, "Reply");
    assert_eq!(reply.item.plan_document.as_deref(), Some("Plan"));
    assert!(reply.earlier.is_none());
}

fn event(id: u64, kind: &str, payload: Value) -> Event {
    serde_json::from_value(json!({
        "id":id, "subjectRevision":id, "subjectId":"chat", "serverId":"runner",
        "kind":kind, "payload":payload, "createdAt":"2026-01-01T00:00:00Z"
    }))
    .unwrap()
}

fn marker(id: u64, kind: &str) -> Event {
    serde_json::from_value(json!({
        "id":id, "subjectId":"chat", "serverId":"", "kind":kind, "payload":{},
        "createdAt":"2026-01-01T00:00:00Z"
    }))
    .unwrap()
}

fn reply(id: &str, sequence: u64, text: &str) -> Value {
    let mut item = assistant(id, sequence);
    item["sessionId"] = "chat".into();
    item["isGenerating"] = false.into();
    item["text"] = text.into();
    item
}

fn active(size: u64) -> Session {
    let mut item = reply("turn", 1, "A🦐");
    item["isGenerating"] = true.into();
    item["messageId"] = "answer".into();
    item["startedAt"] = "2026-01-01T00:00:00Z".into();
    item["textPosition"] = 2.into();
    item["textRevision"] = 4.into();
    item["textResource"] = json!({
        "itemId":"turn","entryKey":"message::answer",
        "fields":[{"name":"text","revision":4,"encoding":"text","sizeBytes":size}]
    });
    let mut session = Session::default();
    session.install(page(vec![item], 4, None));
    session.changed = false;
    session
}

fn chunk(text: &str) -> Value {
    json!({"sessionUpdate":"agent_message_chunk","messageId":"answer",
        "content":{"type":"text","text":text}})
}

#[tokio::test]
async fn contiguous_chunks_extend_a_complete_answer_once_without_refreshing_chat() {
    let (tx, rx) = async_channel::unbounded();
    let mut session = active(6);
    let mut replay = Replay::new(session.cursor);
    let shown = session.history.clone();
    for (id, text) in [(5, " swims"), (5, " again"), (6, "!")] {
        replay
            .apply(&mut session, event(id, "session.output", chunk(text)))
            .unwrap();
    }
    replay.apply(&mut session, marker(6, "keepalive")).unwrap();
    session.publish(&tx).await.unwrap();
    let Update::History(history) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(shown.turns[0].response().unwrap().1.text, "A🦐");
    assert_eq!(history.turns[0].response().unwrap().1.text, "A🦐 swims!");
    assert!(!replay.pending() && !session.snapshot);
    assert_eq!(session.cursor, 6);
    assert!(rx.is_empty());
}

#[test]
fn missing_or_unrelated_prefixes_require_a_fresh_page_instead_of_guessing() {
    for (size, fields) in [
        (8, json!({})),
        (6, json!({"messageId":"next"})),
        (6, json!({"chatItemId":"different"})),
        (6, json!({"parentToolCallId":"agent"})),
        (
            6,
            json!({"sessionUpdate":"agent_message_patch","offset":3,"totalLength":3000,
            "detailResource":{"itemId":"turn","entryKey":"message::answer","fields":[]}}),
        ),
    ] {
        let mut session = active(size);
        let mut replay = Replay::new(session.cursor);
        let mut update = chunk("!");
        update
            .as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        replay
            .apply(&mut session, event(5, "session.output", update))
            .unwrap();
        assert!(replay.pending() && !session.snapshot);
        assert_eq!(session.history.turns[0].response().unwrap().1.text, "A🦐");
    }
}

#[tokio::test]
async fn queue_and_status_frames_refresh_chat_without_fetching_history() {
    let (tx, rx) = async_channel::unbounded();
    let mut session = Session::default();
    let mut replay = Replay::new(0);
    for update in [
        event(
            1,
            "session.queue.updated",
            json!({"queue":[{"id":"next","sessionId":"chat","text":"Next"}]}),
        ),
        event(2, "session.updated", json!({"runtimeState":"running"})),
        event(3, "session.queue.updated", json!({"queue":[]})),
    ] {
        let cursor = update.id;
        replay.apply(&mut session, update).unwrap();
        replay
            .apply(&mut session, marker(cursor, "keepalive"))
            .unwrap();
        session.publish(&tx).await.unwrap();
        assert!(matches!(rx.try_recv(), Ok(Update::RefreshSession)));
        assert!(rx.is_empty());
        assert!(!session.snapshot && !replay.pending());
        assert_eq!(session.cursor, cursor);
    }
    replay
        .apply(
            &mut session,
            event(3, "session.queue.updated", json!({"queue":[]})),
        )
        .unwrap();
    replay.apply(&mut session, marker(3, "keepalive")).unwrap();
    session.publish(&tx).await.unwrap();
    assert!(rx.is_empty());
}

#[tokio::test]
async fn unprojected_output_and_turn_end_share_one_authoritative_page() {
    let (tx, rx) = async_channel::unbounded();
    let mut session = Session::default();
    let mut replay = Replay::new(0);
    for update in [
        event(
            1,
            "session.updated",
            json!({"turnState":"started","turnId":"one"}),
        ),
        event(
            2,
            "session.output",
            json!({"sessionUpdate":"agent_message_chunk",
            "content":{"type":"text","text":"Saved the code"}}),
        ),
        event(
            3,
            "session.updated",
            json!({"turnState":"ended","turnId":"one","stopReason":"end_turn"}),
        ),
        marker(3, "keepalive"),
    ] {
        replay.apply(&mut session, update).unwrap();
    }
    assert!(replay.pending() && !session.snapshot);
    let mut jobs = FuturesUnordered::new();
    let reset = replay
        .catch_up(
            &mut session,
            page(vec![reply("turn", 1, "Saved the code")], 3, None),
            &mut jobs,
            &tx,
        )
        .await
        .unwrap();
    assert!(!reset);
    session.publish(&tx).await.unwrap();
    let Update::History(history) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(
        history.turns[0].response().unwrap().1.text,
        "Saved the code"
    );
    assert!(matches!(rx.try_recv(), Ok(Update::RefreshSession)));
    assert!(rx.is_empty());
    assert!(!replay.pending());
}

#[tokio::test]
async fn a_page_ahead_of_the_socket_covers_queue_changes_without_replaying_old_output() {
    let (tx, rx) = async_channel::unbounded();
    let mut session = Session::default();
    let mut replay = Replay::new(0);
    replay
        .apply(
            &mut session,
            event(
                1,
                "session.output",
                json!({
                    "sessionUpdate":"tool_call","toolCallId":"tool","title":"Read"
                }),
            ),
        )
        .unwrap();
    assert!(replay.pending() && !session.refresh);
    let mut jobs = FuturesUnordered::new();
    let reset = replay
        .catch_up(
            &mut session,
            page(vec![reply("turn", 1, "Done")], 3, None),
            &mut jobs,
            &tx,
        )
        .await
        .unwrap();
    assert!(!reset);
    session.publish(&tx).await.unwrap();
    assert!(matches!(rx.try_recv(), Ok(Update::History(_))));
    assert!(matches!(rx.try_recv(), Ok(Update::RefreshSession)));
    for update in [
        marker(1, "keepalive"),
        event(
            2,
            "session.output",
            json!({"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"old"}}),
        ),
        event(3, "session.queue.updated", json!({"queue":[]})),
        marker(3, "keepalive"),
    ] {
        replay.apply(&mut session, update).unwrap();
    }
    session.publish(&tx).await.unwrap();
    assert!(rx.is_empty());
    assert!(!session.snapshot && !replay.pending());
    assert_eq!(session.cursor, 3);
    replay
        .apply(
            &mut session,
            event(4, "session.error", json!({"message":"offline"})),
        )
        .unwrap();
    assert!(replay.pending() && session.refresh);
}

#[test]
fn missed_revisions_and_reset_markers_cannot_advance_the_resume_cursor() {
    let mut session = Session::default();
    session.install(page(vec![], 7, None));
    let mut replay = Replay::new(session.cursor);
    let gap = event(9, "session.queue.updated", json!({"queue":[]}));
    assert!(replay.apply(&mut session, gap).is_err());
    assert_eq!(session.cursor, 7);
    for control in [
        marker(6, "keepalive"),
        marker(8, "keepalive"),
        marker(7, "snapshot_required"),
    ] {
        replay.apply(&mut session, control).unwrap();
        assert!(session.snapshot);
        assert_eq!(session.cursor, 7);
        session.install(page(vec![], 7, None));
    }
}

#[tokio::test]
async fn reconnect_keeps_older_history_and_refreshes_chat_once_for_skipped_events() {
    let (tx, rx) = async_channel::unbounded();
    let mut session = Session::default();
    session.install(page(
        vec![reply("older", 1, "Old"), reply("same", 2, "Kept")],
        4,
        Some("1"),
    ));
    let latest = page(
        vec![reply("same", 2, "Kept"), reply("new", 3, "New")],
        6,
        Some("2"),
    );
    let mut jobs = FuturesUnordered::new();
    let mut replay = Replay::start(&mut session, latest, &mut jobs, &tx)
        .await
        .unwrap();
    session.publish(&tx).await.unwrap();
    let Update::History(history) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(history.before.as_deref(), Some("1"));
    let ids: Vec<_> = history.turns.iter().map(|t| t.item.id.as_str()).collect();
    assert_eq!(ids, ["older", "same", "new"]);
    assert!(matches!(rx.try_recv(), Ok(Update::RefreshSession)));
    replay.apply(&mut session, marker(6, "keepalive")).unwrap();
    session.publish(&tx).await.unwrap();
    assert!(rx.is_empty());
    assert_eq!(session.cursor, 6);
    assert!(!session.snapshot && !replay.pending());
}

#[tokio::test]
async fn a_lower_live_page_replaces_the_pending_question_and_refreshes_chat_once() {
    let (tx, rx) = async_channel::unbounded();
    let mut session = Session::default();
    let mut old = page(vec![reply("same", 1, "Old")], 10, None);
    old.pending_question = Some(crate::question::Request::plan());
    session.install(old);
    let mut replay = Replay::new(session.cursor);
    replay
        .apply(&mut session, event(11, "session.output", chunk("ignored")))
        .unwrap();
    assert!(replay.pending() && !session.refresh);
    let mut replacement = page(vec![reply("same", 1, "Choose")], 2, None);
    replacement.pending_question = Some(
        serde_json::from_value(json!({
            "questionId":"new", "questions":[{"id":"choice","question":"Which?",
            "options":[{"label":"One"},{"label":"Two"}], "allowsOther":true}]
        }))
        .unwrap(),
    );
    let mut jobs = FuturesUnordered::new();
    let reset = replay
        .catch_up(&mut session, replacement, &mut jobs, &tx)
        .await
        .unwrap();
    assert!(reset && !replay.pending());
    assert_eq!(session.cursor, 2);
    session.publish(&tx).await.unwrap();
    let Update::ResetHistory(history) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(history.turns[0].response().unwrap().1.text, "Choose");
    let question = history.questions.current().unwrap();
    assert_eq!(question.question_id, "new");
    assert!(question.inline());
    assert_eq!(question.questions[0].count(), 3);
    assert!(history.questions.card().unwrap().is_pending());
    assert!(matches!(rx.try_recv(), Ok(Update::RefreshSession)));
    replay.apply(&mut session, marker(2, "keepalive")).unwrap();
    session.publish(&tx).await.unwrap();
    assert!(!session.snapshot && rx.is_empty());
    replay
        .apply(
            &mut session,
            event(3, "session.queue.updated", json!({"queue":[]})),
        )
        .unwrap();
    assert_eq!(session.cursor, 3);
    assert!(session.refresh);
}

#[tokio::test]
async fn a_runner_restart_discards_previous_pages_and_question_state_and_resumes_at_zero() {
    let (tx, rx) = async_channel::unbounded();
    let mut session = Session::default();
    let mut original = page(
        vec![reply("older", 1, "Old"), reply("same", 2, "Obsolete")],
        9,
        Some("1"),
    );
    original.pending_question = Some(crate::question::Request::plan());
    session.install(original);
    assert!(session.history.questions.current().is_some());
    let mut replay = Replay::new(session.cursor);
    replay
        .apply(&mut session, marker(9, "snapshot_required"))
        .unwrap();
    let mut jobs = FuturesUnordered::<Job>::new();
    jobs.push(Box::pin(async {
        let old = page(vec![reply("stale", 0, "Old page")], 9, None);
        (Request::Older("1".into()), Ok(Loaded::Older(old)))
    }));
    let replacement = page(vec![reply("same", 1, "Replacement")], 2, Some("1"));
    let mut next = Replay::start(&mut session, replacement, &mut jobs, &tx)
        .await
        .unwrap();
    assert!(jobs.next().await.is_none());
    session.publish(&tx).await.unwrap();
    let Update::ResetHistory(history) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(history.turns.len(), 1);
    assert_eq!(history.turns[0].response().unwrap().1.text, "Replacement");
    assert_eq!(history.before.as_deref(), Some("1"));
    assert!(history.questions.current().is_none());
    assert!(matches!(rx.try_recv(), Ok(Update::RefreshSession)));
    assert!(rx.is_empty());
    assert_eq!(session.cursor, 2);
    next.apply(&mut session, marker(2, "snapshot_required"))
        .unwrap();
    let mut next = Replay::start(&mut session, page(vec![], 0, None), &mut jobs, &tx)
        .await
        .unwrap();
    session.publish(&tx).await.unwrap();
    assert!(
        matches!(rx.try_recv(), Ok(Update::ResetHistory(h)) if h.turns.is_empty() && h.before.is_none())
    );
    assert!(matches!(rx.try_recv(), Ok(Update::RefreshSession)));
    assert!(rx.is_empty());
    assert_eq!(session.cursor, 0);
    next.apply(&mut session, marker(0, "keepalive")).unwrap();
    next.apply(
        &mut session,
        event(1, "session.queue.updated", json!({"queue":[]})),
    )
    .unwrap();
    assert!(!session.snapshot);
    assert_eq!(session.cursor, 1);
}

#[test]
fn retry_replaces_a_preview_without_overwriting_newer_content() {
    let mut state = active(16);
    let resource = state.history.turns[0].item.text_resource.clone().unwrap();
    let turn = state.history.turn_mut("turn").unwrap();
    turn.item.unavailable.push(resource.clone());
    let request = Request::Body(resource);
    let rows = crate::rows::project(&state.history, &Default::default());
    assert!(
        rows.iter()
            .any(|r| matches!(r.kind, crate::rows::Kind::Body(_)))
    );
    state
        .finish(&request, Ok(Loaded::Body("A🦐 done".into())))
        .unwrap();
    let turn = &state.history.turns[0];
    assert!(turn.item.unavailable.is_empty());
    assert_eq!(turn.response().unwrap().1.text, "A🦐 done");
    state.install(page(vec![reply("turn", 1, "Updated")], 9, None));
    state
        .finish(&request, Ok(Loaded::Body("A🦐 done".into())))
        .unwrap();
    assert_eq!(state.history.turns[0].response().unwrap().1.text, "Updated");
}
