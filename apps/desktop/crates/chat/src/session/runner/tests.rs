mod settings;

use super::*;
use crate::session::History;
use serde_json::{Value, json};

const CHAT: &str = "E874A304-C8EE-461F-A2A9-51BE95188B32";
const PROJECT: &str = "87C02534-FDEE-41DD-9B4F-00AADCF322F8";

fn summary() -> Value {
    json!({
        "id": CHAT, "serverId": "device", "projectId": PROJECT,
        "harnessId": "codex", "title": "History", "cwd": "/repo"
    })
}

fn project() -> Value {
    json!({
        "id": PROJECT, "name": "Sandbox",
        "locations": [{"serverId":"device", "folderPath":"/repo"}]
    })
}

fn existing(projects: Value) -> Result<OpenRequest> {
    let projects: Vec<Project> = serde_json::from_value(projects)?;
    OpenRequest::existing(&projects, CHAT, "device")
}

fn opened() -> Value {
    json!({
        "session": summary(),
        "transcript": {
            "eventCursor": 9, "items": [], "hasMore": false, "hasNewer": false,
            "stateUpdates": [], "setupActivities": []
        },
        "runtime": {"sessionId": CHAT, "configOptions": []}
    })
}

fn detail(response: Value, queue: Value) -> Result<Detail> {
    let detail =
        existing(json!([project()]))?.detail(serde_json::from_value(response)?, "device")?;
    let queue: Vec<Queued> = serde_json::from_value(queue)?;
    Queued::validate(&queue, &detail.session.id, true)?;
    Ok(detail.with_runner_queue(queue))
}

#[test]
fn a_question_can_be_answered_without_an_unsupported_mode_change() {
    use crate::config::Pick;

    let answer = Runner::action(Action::Answer {
        id: "question".into(),
        answers: None,
        exit: Some(Pick::Mode("default".into())),
    });
    assert!(matches!(answer, Ok(Action::Answer { id, exit: None, .. }) if id == "question"));
    assert!(Runner::action(Action::Pick(Pick::Mode("default".into()))).is_err());
    assert!(
        Runner::action(Action::Plan {
            exit: None,
            follow_up: None
        })
        .is_err()
    );
    assert!(Runner::action(Action::Fork).is_err());
    let reply = Runner::answer("question".into(), json!({"queued":true}));
    assert!(matches!(reply, Ok(Effect::AnswerQueued(id)) if id == "question"));
    for body in [
        json!({"accepted":true}),
        json!({"queued":false}),
        json!({"queued":"true"}),
    ] {
        assert!(Runner::answer("question".into(), body).is_err());
    }
}

#[test]
fn runners_support_queue_priority_and_text_edits_without_steering() {
    let prioritize = Runner::action(Action::SendNow("second".into()));
    assert!(matches!(prioritize, Ok(Action::SendNow(id)) if id == "second"));
    let edit = |text: &str, attachments| {
        Runner::action(Action::Update {
            id: "second".into(),
            text: text.into(),
            attachments,
        })
    };
    assert!(edit("changed", vec![]).is_ok());
    assert!(edit(" ", vec![]).is_err());
    let file = serde_json::from_value(json!({
        "fileId":"f", "name":"a", "mimeType":"text/plain", "sizeBytes":1, "kind":"file"
    }))
    .unwrap();
    assert!(edit("changed", vec![file]).is_err());
}

#[test]
fn a_replacement_can_open_an_unlisted_chat_without_ever_requesting_creation() {
    let body = serde_json::to_value(existing(json!([project()])).unwrap()).unwrap();
    assert_eq!(
        body,
        json!({
            "session": {"id": CHAT, "projectId": PROJECT, "harnessId": "codex"},
            "transcriptLimit": 64
        })
    );
    assert!(existing(json!([])).is_err());
    assert!(existing(json!([project(), project()])).is_err());
    let mut foreign = project();
    foreign["locations"][0]["serverId"] = json!("old-device");
    assert!(existing(json!([foreign])).is_err());
    let mut missing = project();
    missing["locations"] = json!([]);
    assert!(existing(json!([missing])).is_err());
}

#[test]
fn opening_binds_history_and_queue_to_the_verified_chat() {
    for field in ["id", "projectId", "serverId", "harnessId", "cwd"] {
        let mut response = opened();
        response["session"][field] = json!("other");
        assert!(detail(response, json!([])).is_err());
    }
    for foreign in [json!("other"), Value::Null] {
        let mut response = opened();
        response["transcript"]["items"] = json!([
            {"sequence":1, "role":"user", "messageId":"one", "sessionId":foreign}
        ]);
        assert!(detail(response, json!([])).is_err());
        let queue = json!([{"id":"one", "sessionId":foreign, "text":"queued"}]);
        assert!(detail(opened(), queue).is_err());
    }
}

#[test]
fn open_and_queue_leave_one_echo_and_preserve_the_remaining_order() {
    let mut response = opened();
    response["session"]["projectId"] = json!(PROJECT.to_ascii_lowercase());
    response["session"]["sidebarState"] = json!("inProgress");
    response["transcript"]["items"] = json!([
        {"sequence":5, "role":"user", "sessionId":CHAT, "messageId":"now", "text":"latest"}
    ]);
    response["transcript"]["nextBefore"] = json!("5");
    response["transcript"]["hasMore"] = json!(true);
    let queue = json!([
        {"sessionId":CHAT, "id":"now", "text":"latest"},
        {"sessionId":CHAT, "id":"NOW", "text":"next"},
        {"sessionId":CHAT, "id":"hidden", "origin":"system", "text":"system"},
        {"sessionId":CHAT, "id":"last", "text":"last"}
    ]);
    let chat = detail(response, queue).unwrap();
    assert_eq!(chat.event_cursor, 9);
    assert!(chat.running());
    assert_eq!(chat.next_sequence(), 6);
    assert!(chat.echoed("now", None));
    assert!(chat.received("NOW"));
    assert!(!chat.echoed("NOW", None));
    assert!(!chat.received("hidden"));
    assert_eq!(
        chat.queue().map(|q| q.id.as_str()).collect::<Vec<_>>(),
        ["NOW", "last"]
    );
    assert_eq!(
        chat.reorder("last", "NOW").unwrap(),
        ["last", "hidden", "NOW"]
    );
    let mut history = History::default();
    history.update(&chat, None);
    assert_eq!(history.step("", true), Some("latest"));
    assert_eq!(history.before("latest"), Some("5"));
}

#[test]
fn status_tracks_pending_turns_streaming_and_questions_without_an_agent_id() {
    let mut response = opened();
    let idle = detail(response.clone(), json!([])).unwrap();
    assert!(!idle.fresh());
    assert!(!idle.running());
    response["transcript"]["items"] = json!([
        {"sequence":1, "role":"assistant", "sessionId":CHAT, "isGenerating":true},
        {"sequence":2, "role":"user", "sessionId":CHAT, "origin":"event"}
    ]);
    assert!(detail(response.clone(), json!([])).unwrap().running());
    response["session"]["sidebarState"] = json!("waitingForUser");
    response["transcript"]["pendingQuestion"] = json!({
        "questionId":"q", "questions":[{"id":"one", "question":"Continue?"}]
    });
    response["transcript"]["sessionPlan"] = json!({
        "entries":[{"content":"Run","status":"pending"}]
    });
    let waiting = detail(response, json!([])).unwrap();
    assert!(waiting.waiting_for_user());
    assert!(!waiting.running());
    assert_eq!(waiting.approvals().unwrap().question_id, "q");
    assert_eq!(waiting.session_plan.unwrap().entries[0].content, "Run");
}

#[test]
fn a_retry_cannot_infer_missing_delivery_from_a_broken_or_unrelated_page() {
    let page = json!({
        "eventCursor":10, "hasNewer":true, "hasMore":true, "nextBefore":"4",
        "items":[{"sessionId":CHAT,"sequence":4,"role":"user","messageId":"earlier"}]
    });
    let read = |raw| {
        let mut cursor = 9;
        serde_json::from_value::<Page>(raw)
            .unwrap()
            .earlier(CHAT, 6, &mut cursor)
    };
    assert_eq!(
        read(page.clone()).unwrap().next_before.as_deref(),
        Some("4")
    );
    let mut rewound = page.clone();
    rewound["eventCursor"] = json!(8);
    assert!(read(rewound).is_err());
    for key in ["sessionId", "sequence"] {
        let mut invalid = page.clone();
        invalid["items"][0][key] = Value::Null;
        assert!(read(invalid).is_err());
    }
    for next in [Value::Null, json!("2"), json!("6")] {
        let mut invalid = page.clone();
        invalid["nextBefore"] = next;
        assert!(read(invalid).is_err());
    }
}
