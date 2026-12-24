use super::*;
use crate::{
    rows::{self, Disclosure, Kind},
    subagent::Availability,
    tests::{assistant, page, patch},
};
use serde_json::json;

fn viewer() -> Session {
    let mut item = assistant("turn", 1);
    item["hasDetails"] = true.into();
    item["isGenerating"] = false.into();
    item["stopDetail"] = "Parent failed".into();
    item["retryable"] = true.into();
    let agent = OpenSubagent {
        tool_call_id: "agent".into(),
        task_id: None,
        title: "Read".into(),
        new_tab: false,
    };
    let mut s = Session {
        mirror: Some(Mirror::new(agent)),
        ..Session::default()
    };
    s.install(page(vec![item], 10, None));
    s
}

fn event(id: u64, payload: Value) -> Event {
    Event {
        id,
        subject_id: "chat".into(),
        previous_event_id: Some(id - 1),
        kind: "session.output".into(),
        payload,
        ..Event::default()
    }
}

fn child(text: &str, offset: u64) -> Value {
    let mut patch = patch(
        "child",
        3,
        text,
        offset,
        offset + text.encode_utf16().count() as u64,
    );
    patch["parentToolCallId"] = "agent".into();
    patch["detailResource"]["entryKey"] = "message:agent:child".into();
    patch
}

#[tokio::test]
async fn publishes_only_the_agent_and_tracks_its_background_lifecycle() {
    let (tx, rx) = async_channel::unbounded();
    let mut s = viewer();
    s.publish(&tx).await.unwrap();
    assert!(rx.is_empty());
    let load = s.mirror.as_mut().unwrap().take_request().unwrap();
    assert_eq!(load, Request::Details("turn".into(), "latest".into()));
    assert!(s.missing_prefix(&child("!", 2)));
    let details = serde_json::from_value(json!({"itemId":"turn","entries":[
        {"key":"tool:agent","position":1,"revision":1,"payload":{
            "sessionUpdate":"tool_call","toolCallId":"agent","kind":"agent","status":"completed",
            "rawInput":{"prompt":"Read"},"_meta":{"codevisorSubagent":{"taskId":"task"}}
        }},
        {"key":"message:agent:child","position":3,"revision":3,"payload":child("Hi", 0)}
    ]}))
    .unwrap();
    s.finish(&load, Ok(Loaded::Details(details))).unwrap();
    assert!(!s.missing_prefix(&child("!", 2)));
    s.publish(&tx).await.unwrap();
    let Update::Subagent(update) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(update.availability, Availability::Available);
    let history = update.history.unwrap();
    assert_eq!(history.turns[0].item.text, "Read");
    assert_eq!(history.turns[1].response().unwrap().1.text, "Hi");
    assert!(
        rows::archive(&history, &Disclosure::default())
            .iter()
            .all(|line| line.message().is_some_and(|row| row.kind != Kind::Error))
    );

    s.apply(event(11, patch("parent", 11, "Parent", 0, 6)))
        .unwrap();
    s.apply(event(
        12,
        json!({"sessionUpdate":"question","chatItemId":"turn","questionId":"ask",
        "questions":[{"id":"q","question":"Allow?","isApproval":true}]}),
    ))
    .unwrap();
    s.publish(&tx).await.unwrap();
    assert!(rx.is_empty());
    s.apply(event(
        13,
        json!({"backgroundTasks":[{"id":"task","toolUseId":"agent",
        "taskType":"subagent","status":"running"}]}),
    ))
    .unwrap();
    s.apply(event(14, child("!", 2))).unwrap();
    s.publish(&tx).await.unwrap();
    let Update::Subagent(update) = rx.try_recv().unwrap() else {
        panic!()
    };
    let live = update.history.unwrap();
    assert!(live.turns[1].item.is_generating);
    assert!(live.questions.current().is_none());
    assert!(live.turns[1].response().is_none());
    s.apply(event(15, json!({"backgroundTasks":[]}))).unwrap();
    s.publish(&tx).await.unwrap();
    let Update::Subagent(update) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(
        update.history.unwrap().turns[1].response().unwrap().1.text,
        "Hi!"
    );
    assert!(rx.is_empty());
}

#[tokio::test]
async fn a_failed_search_finishes_without_publishing_the_parent_or_looping() {
    let (tx, rx) = async_channel::unbounded();
    let mut s = viewer();
    s.publish(&tx).await.unwrap();
    let load = s.mirror.as_mut().unwrap().take_request().unwrap();
    assert!(s.finish(&load, Err(anyhow::anyhow!("gone"))).is_err());
    s.publish(&tx).await.unwrap();
    let Update::Subagent(update) = rx.try_recv().unwrap() else {
        panic!()
    };
    assert_eq!(update.availability, Availability::Unavailable);
    assert!(update.history.is_none());
    assert!(s.mirror.as_mut().unwrap().take_request().is_none());
    assert!(rx.is_empty());
}

#[tokio::test]
async fn a_detail_response_from_before_a_refresh_cannot_consume_the_new_cursor() {
    let (tx, rx) = async_channel::unbounded();
    let mut s = viewer();
    s.publish(&tx).await.unwrap();
    let old = s.mirror.as_mut().unwrap().take_request().unwrap();
    let mut fresh = assistant("turn", 1);
    fresh["isGenerating"] = false.into();
    fresh["hasDetails"] = true.into();
    fresh["revision"] = 2.into();
    s.install(page(vec![fresh], 11, None));
    s.publish(&tx).await.unwrap();
    let stale = serde_json::from_value(json!({
        "itemId":"turn","revision":1,"entries":[],"previousBefore":"stale"
    }))
    .unwrap();
    s.finish(&old, Ok(Loaded::Details(stale))).unwrap();
    s.publish(&tx).await.unwrap();
    assert_eq!(s.mirror.as_mut().unwrap().take_request(), Some(old));
    assert!(rx.is_empty());
}
