use super::*;
use crate::navigation::Navigation;
use serde_json::json;

#[test]
fn archive_restore_warnings_require_the_matching_workspace_and_server_and_advance_once() {
    let mut events = Events::new("server", 0);
    let mut next = 0;
    let mut frame = |change: serde_json::Value| {
        next += 1;
        let mut ws = json!({
            "id":"ws", "serverId":"server", "projectId":"project",
            "createdAt":"initial", "isArchived":false, "archiveRestoreIncomplete":true
        });
        ws.as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        serde_json::to_vec(&json!({
            "id":next, "previousEventId":next-1, "kind":"workspace.updated",
            "serverId":"server", "subjectId":"ws", "payload":ws
        }))
        .unwrap()
    };
    for change in [
        json!({"archiveRestoreIncomplete":false}),
        json!({"archiveRestoreIncomplete":"true"}),
        json!({"isArchived":true}),
        json!({"serverId":"other"}),
        json!({"id":"other"}),
        json!({"createdAt":""}),
        json!({"projectId":null}),
    ] {
        assert!(events.decode(&frame(change)).unwrap().is_none());
    }
    let warning = frame(json!({"name":"private title"}));
    let decoded = events
        .decode(&warning)
        .unwrap()
        .expect("missing incomplete restore");
    assert!(
        matches!(&decoded, Update::ArchiveRestoreIncomplete { workspace, project, created_at }
        if workspace == "ws" && project == "project" && created_at == "initial")
    );
    assert!(!format!("{decoded:?}").contains("private title"));
    assert!(events.decode(&warning).unwrap().is_none());
    assert!(
        events
            .decode(&frame(json!({"archiveRestoreIncomplete":false})))
            .unwrap()
            .is_none()
    );
}

#[test]
fn account_changes_expire_model_choices_once_per_feed_event() {
    let mut events = Events::new("server", 0);
    for (index, kind) in [
        "harness.auth.updated",
        "harness.account.updated",
        "harness.lifecycle.updated",
    ]
    .iter()
    .enumerate()
    {
        let frame = serde_json::to_vec(&json!({
            "id":index+1, "previousEventId":index, "kind":kind,
            "serverId":"server", "subjectId":"codex", "payload":{}
        }))
        .unwrap();
        assert!(
            matches!(events.decode(&frame).unwrap(), Some(Update::Catalog)),
            "{kind}"
        );
        assert!(events.decode(&frame).unwrap().is_none());
    }
}

#[test]
fn synced_harness_preferences_invalidate_models_without_losing_settings_refresh() {
    let mut events = Events::new("server", 0);
    let frame = br#"{"serverId":"server","id":1,"kind":"sync.changed","payload":{"namespace":"harnesses"}}"#;
    assert!(matches!(
        events.decode(frame).unwrap(),
        Some(Update::HarnessSettings)
    ));
    assert!(events.decode(frame).unwrap().is_none());
}

#[test]
fn sharing_changes_invalidate_the_machine_once_on_its_own_feed() {
    let mut events = Events::new("server", 6);
    let frame = br#"{"id":7,"previousEventId":6,"serverId":"server","kind":"server.features.updated","payload":{}}"#;
    assert!(events.decode(frame).unwrap().is_none());
    assert!(std::mem::take(&mut events.features_changed));
    assert!(events.decode(frame).unwrap().is_none());
    assert!(!events.features_changed);
}

#[test]
fn account_notices_require_a_message_and_an_id_and_ignore_replay() {
    let mut events = Events::new("server", 0);
    let notice = |id, payload| {
        serde_json::to_vec(&json!({
            "id":id, "serverId":"server", "kind":"harness.notice",
            "subjectId":"claude-code", "payload":payload
        }))
        .unwrap()
    };
    for (i, invalid) in [
        json!({"id":"n1"}),
        json!({"message":"Check the account."}),
        json!({"id":"n1","message":" "}),
        json!({"id":"n1\n","message":"Details"}),
        json!({"id":"n2","message":"a".repeat(4097)}),
    ]
    .into_iter()
    .enumerate()
    {
        assert!(events.decode(&notice(i + 1, invalid)).unwrap().is_none());
    }
    let frame = notice(6, json!({"id":"n1","message":"Check the account."}));
    let Some(Update::HarnessNotice(notice)) = events.decode(&frame).unwrap() else {
        panic!()
    };
    assert_eq!(notice.id, "n1");
    assert_eq!(notice.message, "Check the account.");
    let debug = format!("{notice:?}");
    assert!(!debug.contains("n1") && !debug.contains("account"));
    assert!(events.decode(&frame).unwrap().is_none());
}

#[test]
fn update_pauses_follow_verified_frames_and_release_sessions_individually() {
    let chat = "9629BD0D-B82D-48E3-B325-4621B938005C";
    let mut events = Events::new("server", 0);
    let frame = |id, payload| {
        serde_json::to_vec(&json!({
            "id":id, "kind":"restart.drain.updated", "serverId":"server", "payload":payload
        }))
        .unwrap()
    };
    let drain = frame(1, json!({"state":"draining","remaining":1}));
    events.decode(&drain).unwrap();
    let pause = events.pause.take().expect("update must hold new sends");
    assert_eq!(pause.subject(None, ""), Some("Codevisor"));
    assert_eq!(pause.subject(Some(chat), "codex"), Some("Codevisor"));

    let resume = frame(
        2,
        json!({"state":"idle","remaining":0,"pausedSessionIds":[chat.to_lowercase()]}),
    );
    events.decode(&resume).unwrap();
    let pause = events.pause.take().unwrap();
    assert_eq!(pause.subject(None, "codex"), None);
    assert_eq!(pause.subject(Some(chat), "codex"), Some("Codevisor"));
    assert_eq!(
        pause.subject(Some("50ff5dbb-f585-4479-a000-e5b9a030db04"), "codex"),
        None
    );
    events.decode(&drain).unwrap();
    events
        .decode(&frame(3, json!({"state":"idle","pausedSessionIds":false})))
        .unwrap();
    assert!(events.pause.is_none());
    events
        .decode(&frame(4, json!({"state":"idle","remaining":0})))
        .unwrap();
    assert_eq!(
        events.pause.take().unwrap().subject(Some(chat), "codex"),
        None
    );
}

#[test]
fn wrong_or_missing_server_rejects_even_control_and_replayed_frames() {
    let mut events = Events::new("server", 6);
    for frame in [
        json!({"id":6, "kind":"keepalive", "serverId":"other"}),
        json!({"id":5, "kind":"mcp.updated", "serverId":"other"}),
        json!({"id":7, "kind":"snapshot_required", "serverId":"other"}),
        json!({"id":7, "kind":"navigation.changed", "serverId":"other", "previousEventId":2}),
        json!({"id":7, "kind":"plugin.subscriptions.updated"}),
        json!({"id":7, "kind":"sync.changed", "serverId":null}),
    ] {
        let error = events
            .decode(&serde_json::to_vec(&frame).unwrap())
            .unwrap_err();
        assert!(error.is::<IdentityMismatch>());
        assert_eq!(events.cursor, 6);
    }
}

#[test]
fn mcp_bursts_retain_one_target_and_do_not_delay_subscription_changes() {
    let mut events = Events::new("server", 4);
    let first = br#"{"id":5,"serverId":"server","kind":"mcp.updated","subjectId":"tools","payload":{"id":"tools"}}"#;
    let repeated = br#"{"id":6,"serverId":"server","kind":"mcp.updated","payload":{"id":"tools"},"previousEventId":5}"#;
    assert!(events.decode(first).unwrap().is_none());
    assert!(events.decode(repeated).unwrap().is_none());

    for (id, session) in [(7, "one"), (8, "two")] {
        let frame = json!({
            "id":id, "previousEventId":id - 1, "serverId":"server",
            "kind":"plugin.subscriptions.updated", "subjectId":"plugin-event-subscriptions",
            "payload":{"sessionId":session}
        });
        let bytes = serde_json::to_vec(&frame).unwrap();
        assert!(matches!(
            events.decode(&bytes).unwrap(),
            Some(Update::PluginSubscriptions { session_id: Some(target) }) if target == session
        ));
        assert!(events.decode(&bytes).unwrap().is_none());
    }

    assert!(matches!(events.take_mcp(), Some(Update::Mcp { id: Some(id) }) if id == "tools"));
    assert!(events.decode(repeated).unwrap().is_none());
    assert!(events.take_mcp().is_none());
    assert_eq!(events.cursor, 8);
}

#[test]
fn overlapping_or_unknown_targets_refresh_the_machine_without_losing_the_cursor() {
    let mut events = Events::new("server", 0);
    for (id, target) in [(1, "one"), (2, "two"), (3, "one")] {
        let frame =
            json!({"id":id,"serverId":"server","kind":"mcp.updated","payload":{"id":target}});
        assert!(
            events
                .decode(&serde_json::to_vec(&frame).unwrap())
                .unwrap()
                .is_none()
        );
    }
    assert!(matches!(events.take_mcp(), Some(Update::Mcp { id: None })));

    let unknown = br#"{"id":4,"serverId":"server","kind":"mcp.updated","payload":{}}"#;
    assert!(events.decode(unknown).unwrap().is_none());
    assert!(matches!(events.take_mcp(), Some(Update::Mcp { id: None })));
    let malformed = br#"{
        "id":5,"serverId":"server","kind":"plugin.subscriptions.updated",
        "subjectId":"plugin-event-subscriptions","payload":{"sessionId":" "}
    }"#;
    assert!(matches!(
        events.decode(malformed).unwrap(),
        Some(Update::PluginSubscriptions { session_id: None })
    ));
    assert_eq!(events.cursor, 5);
}

#[test]
fn update_status_preserves_the_channel_and_does_not_mask_future_events() {
    let mut events = Events::new("server", 0);
    let event = br#"{"serverId":"server","id":1,"kind":"update.changed","payload":{"channel":"alpha","updateAvailable":true}}"#;
    assert!(matches!(
        events.decode(event).unwrap(),
        Some(Update::Availability { channel, available: true }) if channel == "alpha"
    ));
    let run =
        br#"{"serverId":"server","id":2,"kind":"update.run.updated","payload":{"state":"idle"}}"#;
    assert!(matches!(
        events.decode(run).unwrap(),
        Some(Update::UpdateRun)
    ));
    assert!(events.decode(run).unwrap().is_none());
    assert_eq!(events.cursor, 2);
    let setup =
        br#"{"serverId":"server","id":3,"kind":"firstRun.updated","payload":{"state":"done"}}"#;
    assert!(matches!(
        events.decode(setup).unwrap(),
        Some(Update::FirstRun)
    ));
    assert!(events.decode(setup).unwrap().is_none());
}

#[test]
fn sandbox_power_changes_invalidate_machine_state_without_a_profile_edit() {
    let mut events = Events::new("server", 0);
    let frame=br#"{"serverId":"server","id":1,"kind":"sync.changed","payload":{"namespace":"sandbox-records"}}"#;
    assert!(matches!(
        events.decode(frame).unwrap(),
        Some(Update::SandboxRecords)
    ));
    assert!(events.decode(frame).unwrap().is_none());
}

#[test]
fn changes_to_hosts_and_profiles_invalidate_sandbox_choices_only_once_per_frame() {
    let mut events = Events::new("server", 0);
    for (index, namespace) in ["sandbox-accounts", "sandbox-profiles"]
        .into_iter()
        .enumerate()
    {
        let message = serde_json::to_vec(&serde_json::json!({
            "serverId":"server","id":index+1,"kind":"sync.changed","payload":{"namespace":namespace}
        }))
        .unwrap();
        assert!(matches!(
            events.decode(&message).unwrap(),
            Some(Update::SandboxProfiles)
        ));
        assert!(events.decode(&message).unwrap().is_none());
    }
}

#[test]
fn voice_gating_follows_feature_flag_changes_without_reloading_on_every_sync() {
    let mut events = Events::new("server", 0);
    let prefs = br#"{"serverId":"server","id":1,"kind":"sync.changed","payload":{"namespace":"client-preferences"}}"#;
    let flags = br#"{"serverId":"server","id":2,"kind":"sync.changed","payload":{"namespace":"feature-flags","entries":[]}}"#;
    let legacy = br#"{"serverId":"server","id":3,"kind":"sync.changed"}"#;
    assert!(matches!(
        events.decode(prefs).unwrap(),
        Some(Update::Preferences)
    ));
    assert!(matches!(
        events.decode(flags).unwrap(),
        Some(Update::FeatureFlags)
    ));
    assert!(matches!(
        events.decode(legacy).unwrap(),
        Some(Update::LegacySettings)
    ));
    assert_eq!(events.cursor, 3);
}

#[test]
fn apply_navigation_stream_in_order_and_reject_gaps_before_mutating() {
    let mut events = Events::new("server", 6);
    let mut snapshot: Navigation = serde_json::from_str(
        r#"{
        "eventCursor":6,"projects":[],"workspaces":[],"sessions":[],"panes":[],
        "checkouts":[{"id":"a","path":"/a"},{"id":"b","path":"/b"}]
    }"#,
    )
    .unwrap();
    let update = br#"{"serverId":"server","kind":"navigation.changed","id":10,"previousEventId":7,"payload":{
        "eventCursor":10,"projects":[],"workspaces":[],"sessions":[],"panes":[],
        "deleted":[{"table":"checkouts","id":"a"}],"checkouts":[{"id":"b","path":"/new"}]
    }}"#;
    assert!(events.decode(update).is_err());
    assert_eq!(events.cursor, 6);
    assert!(
        events
            .decode(br#"{"serverId":"server","kind":"update.changed","id":7}"#)
            .unwrap()
            .is_none()
    );
    let Some(Update::Delta(delta)) = events.decode(update).unwrap() else {
        panic!()
    };
    snapshot.apply(*delta);
    assert_eq!(snapshot.checkouts.len(), 1);
    assert_eq!(snapshot.checkouts[0].path, "/new");
    assert_eq!(events.cursor, 10);
    assert!(events.decode(update).unwrap().is_none());
    assert!(
        events
            .decode(br#"{"serverId":"server","kind":"keepalive","id":12}"#)
            .is_err()
    );
}

#[test]
fn messages_and_unrelated_sync_events_leave_the_roster_alone() {
    let mut events = Events::new("machine", 0);
    let mut apply = |kind: &str, namespace: &str| {
        let message = serde_json::to_vec(&serde_json::json!({
            "serverId":"machine", "id":events.cursor+1,"previousEventId":events.cursor,
            "kind":kind,"payload":{"namespace":namespace}
        }))
        .unwrap();
        events.decode(&message).unwrap()
    };
    assert!(apply("bot.message", "").is_none());
    assert!(matches!(
        apply("sync.changed", "voice"),
        Some(Update::Settings)
    ));
    assert!(matches!(
        apply("sync.changed", "workspace-sections"),
        Some(Update::WorkspaceSections)
    ));
    assert!(matches!(
        apply("sync.changed", "bot-sections"),
        Some(Update::BotSections)
    ));
    assert!(matches!(
        apply("sync.changed", "codevisor-skills"),
        Some(Update::Skills)
    ));
    assert!(matches!(apply("bot.updated", ""), Some(Update::Bots)));
    assert_eq!(events.cursor, 6);
}

#[test]
fn pane_and_checkout_only_deltas_leave_bot_previews_intact() {
    for (table, expected) in [
        ("workspace_panes", false),
        ("checkouts", false),
        ("sessions", true),
        ("workspaces", true),
    ] {
        let mut events = Events::new("server", 1);
        let message = serde_json::to_vec(&serde_json::json!({
            "serverId":"server","id":2,"previousEventId":1,"kind":"navigation.changed",
            "payload":{"eventCursor":2,"projects":[],"sessions":[],"workspaces":[],"panes":[],
            "checkouts":[],"deleted":[{"table":table,"id":"one"}]}
        }))
        .unwrap();
        let Some(Update::Delta(delta)) = events.decode(&message).unwrap() else {
            panic!("Expected a delta")
        };
        assert_eq!(delta.affects_bot_navigation(), expected);
    }
}
