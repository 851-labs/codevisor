use super::{bind, outbox, prompt};
use crate::{
    BotState,
    action::{Delivery, SessionApi},
    outbox::Outbox,
    session::Detail,
};
use desktop_transcript::SessionSummaryUpdate;
use gpui::Task;
use serde_json::{Value, json};

fn summary(title: &str) -> Value {
    json!({
        "id":"chat", "projectId":"project", "serverId":"machine", "workspaceId":"workspace",
        "harnessId":"codex", "agentSessionId":"agent", "harnessAccountId":"account",
        "title":title, "origin":"codevisor", "cwd":"/work", "worktreeName":"branch",
        "checkoutId":"checkout", "createdAt":"2026-01-01T00:00:00Z",
        "updatedAt":"2026-01-02T00:00:00Z", "createdBy":"user",
        "configSelections":{"model":"one"}, "unavailableConfigSelections":{"effort":"low"},
        "sidebarState":"idle", "sidebarStateChangedAt":"2026-01-02T00:00:00Z",
        "latestAttentionSequence":3, "lastSeenAttentionSequence":3, "unreadCount":0,
        "hasUnreadError":false, "actionRequired":false, "pendingPlanApproval":false,
        "usage":{"inputTokens":7,"costKind":"reported"}, "labels":{"color":"blue"}
    })
}

fn hydrated(session: Value) -> Detail {
    serde_json::from_value(json!({
        "session":session, "eventCursor":9, "promptQueue":[],
        "items":[{"role":"user","messageId":"prompt","text":"hello","sequence":1}]
    }))
    .unwrap()
}

fn read_queue(outbox: &mut Outbox, detail: &Detail, items: Value) {
    let read = outbox.begin_queue_read(detail);
    outbox.finish_queue_read(read, serde_json::from_value(items).unwrap());
}

fn chat() -> (Outbox, Detail, SessionSummaryUpdate) {
    let mut outbox = outbox("chat");
    bind(&mut outbox, "machine", None);
    outbox.bot = BotState::Ordinary;
    let detail = hydrated(summary("Original"));
    assert!(outbox.install(&detail));
    read_queue(&mut outbox, &detail, json!([]));
    let update = SessionSummaryUpdate {
        connection_id: outbox.api.client.connection_id(),
        cursor: 10,
        summary: summary("Renamed"),
    };
    (outbox, detail, update)
}

#[test]
fn consecutive_renames_track_the_last_title_without_advancing_either_read_cursor() {
    let (outbox, mut detail, mut update) = chat();
    for title in ["A", "B", "Original", "A", "B", "C"] {
        update.summary = summary(title);
        assert!(outbox.accept_rename(&outbox.api, &mut detail, &update));
        assert_eq!(detail.event_cursor, 9);
        assert!(outbox.reads.current(None, 9));
        assert!(detail.echoed("prompt", None));
        assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
        update.cursor += 1;
    }
    assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
}

#[test]
fn a_deferred_side_chat_and_known_optional_metadata_can_match_exactly() {
    let (outbox, _, mut update) = chat();
    let mut deferred = summary("Original");
    for key in [
        "agentSessionId",
        "harnessAccountId",
        "worktreeName",
        "checkoutId",
        "updatedAt",
        "createdBy",
        "configSelections",
        "unavailableConfigSelections",
        "labels",
    ] {
        deferred.as_object_mut().unwrap().remove(key);
    }
    deferred["usage"] = json!({});
    let mut complete = summary("Original");
    complete["createdBy"] = "agent".into();
    complete["createdByAgentId"] = "creator".into();
    complete["createdByAgentMachineId"] = "source".into();
    complete["forkedFromAgentId"] = "parent".into();
    complete["forkedFromAgentMachineId"] = "origin".into();
    complete["isDetached"] = true.into();
    complete["usage"] = json!({
        "used":1, "size":100, "inputTokens":2, "cachedInputTokens":1, "outputTokens":3,
        "reasoningOutputTokens":1, "totalTokens":5, "costAmount":0.04, "costCurrency":"USD",
        "costKind":"estimated"
    });
    for session in [deferred, complete] {
        let mut detail = hydrated(session.clone());
        update.summary = session;
        update.summary["title"] = "Renamed".into();
        assert!(outbox.accept_rename(&outbox.api, &mut detail, &update));
    }
}

#[test]
fn a_changed_title_cannot_hide_runtime_session_or_worktree_changes() {
    let (outbox, mut detail, mut update) = chat();
    for (field, value) in [
        ("id", json!("other")),
        ("projectId", json!("other")),
        ("serverId", json!("other")),
        ("workspaceId", json!("other")),
        ("createdAt", json!("2026-02-01T00:00:00Z")),
        ("updatedAt", json!("2026-02-01T00:00:00Z")),
        ("cwd", json!("/other")),
        ("worktreeName", json!("other")),
        ("checkoutId", json!("other")),
        ("harnessId", json!("other")),
        ("agentSessionId", json!("other")),
        ("harnessAccountId", json!(null)),
        ("configSelections", json!({"model":"two"})),
        ("unavailableConfigSelections", json!({})),
        ("sidebarState", json!("inProgress")),
        ("pendingPlanApproval", json!(true)),
        ("actionRequired", json!(true)),
        ("usage", json!({})),
        ("unreadCount", json!(1)),
        ("labels", json!({"color":"red"})),
        ("modeId", json!("plan")),
        ("configOptions", json!([])),
        ("runtimeState", json!("idle")),
        ("backgroundTasks", json!([])),
        ("goalCleared", json!(true)),
        ("turnState", json!("ended")),
        ("sessionUpdate", json!("usage_update")),
        ("queue", json!([])),
        ("future", json!(null)),
        ("title", json!("  ")),
        ("title", json!(null)),
        ("title", json!("Original")),
    ] {
        update.summary = summary("Renamed");
        update.summary[field] = value;
        assert!(
            !outbox.accept_rename(&outbox.api, &mut detail, &update),
            "{field}"
        );
    }
    for field in summary("Original").as_object().unwrap().keys() {
        update.summary = summary("Renamed");
        update.summary.as_object_mut().unwrap().remove(field);
        assert!(
            !outbox.accept_rename(&outbox.api, &mut detail, &update),
            "{field}"
        );
    }
}

#[test]
fn equally_incomplete_or_unrecognized_summaries_still_require_hydration() {
    let (outbox, _, mut update) = chat();
    let mut rejected = |session: Value| {
        let mut detail = hydrated(session.clone());
        update.summary = session;
        update.summary["title"] = "Renamed".into();
        assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
    };
    rejected(json!({"id":"chat","serverId":"machine","title":"Original"}));
    for field in [
        "id",
        "serverId",
        "projectId",
        "workspaceId",
        "harnessId",
        "cwd",
        "createdAt",
        "origin",
        "title",
        "sidebarState",
        "sidebarStateChangedAt",
        "latestAttentionSequence",
        "lastSeenAttentionSequence",
        "unreadCount",
        "hasUnreadError",
        "actionRequired",
        "pendingPlanApproval",
        "usage",
    ] {
        let mut session = summary("Original");
        session.as_object_mut().unwrap().remove(field);
        rejected(session);
    }
    for (field, value) in [
        ("unknown", json!(true)),
        ("sessionUpdate", json!("session_info_update")),
        ("workspaceId", json!(" ")),
        ("createdAt", json!(null)),
        ("origin", json!("future")),
        ("sidebarState", json!("other")),
        ("actionRequired", json!(true)),
        ("unreadCount", json!(-1)),
        ("hasUnreadError", json!(0)),
        ("usage", json!({"unknown":3})),
        ("usage", json!({"costKind":"future"})),
        ("usage", json!({"inputTokens":"7"})),
        ("labels", json!({"color":false})),
        ("isArchived", json!(true)),
        ("talkingToAgent", json!(true)),
    ] {
        let mut session = summary("Original");
        session[field] = value;
        rejected(session);
    }
}

#[test]
fn mismatched_connections_refreshes_and_stale_cursors_cannot_reuse_a_baseline() {
    let (mut current, mut detail, mut update) = chat();
    let other = outbox("chat");
    let mut wrong_server = summary("Original");
    wrong_server["serverId"] = "other".into();
    let mut wrong_detail = hydrated(wrong_server.clone());
    update.summary = wrong_server;
    update.summary["title"] = "Renamed".into();
    assert!(!current.accept_rename(&current.api, &mut wrong_detail, &update));
    update.summary = summary("Renamed");
    let sibling = SessionApi::new(current.api.client.clone(), "other");
    assert!(!current.accept_rename(&other.api, &mut detail, &update));
    assert!(!current.accept_rename(&sibling, &mut detail, &update));
    update.connection_id = other.api.client.connection_id();
    assert!(!current.accept_rename(&current.api, &mut detail, &update));
    update.connection_id = current.api.client.connection_id();
    for cursor in [0, 8, 9, 11, u64::MAX] {
        update.cursor = cursor;
        assert!(!current.accept_rename(&current.api, &mut detail, &update));
    }
    update.cursor = 10;
    detail.invalidate_summary();
    assert!(!current.accept_rename(&current.api, &mut detail, &update));
    let mut fresh = hydrated(summary("Original"));
    assert!(current.reads.install(None, 10));
    assert!(!current.accept_rename(&current.api, &mut fresh, &update));
}

#[test]
fn both_queue_snapshots_must_be_current_successful_and_empty() {
    let (mut outbox, mut detail, update) = chat();
    let pending = json!([{"id":"waiting","text":"Wait","steered":true}]);
    let mut prior = hydrated(summary("Original"));
    prior.prompt_queue = serde_json::from_value(pending.clone()).unwrap();
    let current = hydrated(summary("Original"));
    let mut stale = hydrated(summary("Original"));
    stale.event_cursor = 8;
    for (snapshot, result) in [
        (&prior, json!([])),
        (&current, Value::Null),
        (&current, pending.clone()),
        (&stale, json!([])),
    ] {
        read_queue(&mut outbox, snapshot, result);
        assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
    }
    read_queue(&mut outbox, &detail, json!([]));
    outbox.queue_task = Some(Task::ready(()));
    assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
    outbox.queue_task = None;
    detail.prompt_queue = serde_json::from_value(pending).unwrap();
    assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
    detail.prompt_queue.clear();
    assert!(outbox.accept_rename(&outbox.api, &mut detail, &update));
}

#[test]
fn pending_delivery_steering_and_unverified_or_retired_outboxes_always_refresh() {
    let (mut outbox, mut detail, update) = chat();
    outbox.bot = BotState::Loading;
    assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
    outbox.bot = BotState::Ordinary;
    outbox.steer_task = Some(Task::ready(()));
    assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
    outbox.steer_task = None;
    outbox.requests.insert("sending".into(), Task::ready(()));
    assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
    read_queue(&mut outbox, &detail, json!([]));
    outbox.requests.clear();
    assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
    read_queue(&mut outbox, &detail, json!([]));
    outbox.entries.push(prompt(1, Delivery::Queue), vec![]);
    assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
    let _ = outbox.entries.ready().unwrap().start(vec![]);
    assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
    outbox.invalidate();
    outbox.bot = BotState::Ordinary;
    assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
}

#[test]
fn prompts_approvals_active_turns_and_runner_details_always_refresh() {
    let (outbox, mut detail, update) = chat();
    detail.runner = true;
    assert!(!outbox.accept_rename(&outbox.api, &mut detail, &update));
    for extra in [
        json!({"pendingQuestion":{"questionId":"request","questions":[]}}),
        json!({"pendingPlanApproval":true}),
        json!({"updateGate":{"harnessName":"Codex"}}),
        json!({"autoResume":{"state":"resuming"}}),
        json!({"items":[{"role":"assistant","isGenerating":true}]}),
    ] {
        let mut raw = json!({"session":summary("Original"), "eventCursor":9, "promptQueue":[]});
        raw.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let mut active = serde_json::from_value(raw).unwrap();
        assert!(!outbox.accept_rename(&outbox.api, &mut active, &update));
    }
}
