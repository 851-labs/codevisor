use crate::sandbox::{Lifecycle, Sandbox};
use serde_json::{Value, from_value, json};

fn sandbox(extra: Value) -> Sandbox {
    let mut record = json!({
        "id":"box","provider":"daytona","projectId":"local","remoteProjectId":"remote",
        "name":"Sandbox","createdAt":"2026-01-01T00:00:00Z","state":"ready",
        "machineId":"server","deviceId":"device","providerMachineId":"runner","profileId":"profile"
    });
    record
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    from_value(record).unwrap()
}

#[test]
fn setup_shows_the_latest_attempt_for_each_stage_even_without_a_plan() {
    let s = sandbox(json!({"state":"cloning", "steps":[
        {"stage":"sync","startedAt":"2026-01-01T00:00:30Z"},
        {"stage":"sync","startedAt":"2026-01-01T00:01:00Z","endedAt":"2026-01-01T00:01:02Z"},
        {"stage":"clone","startedAt":"2026-01-01T00:01:00Z"}
    ]}));
    let stages = s.stages();
    assert_eq!(stages.len(), 2);
    assert!(stages[0].1.unwrap().ended_at.is_some());
    assert_eq!(stages[1].0, "clone");
}

#[test]
fn an_archive_still_writing_its_placeholder_cannot_be_restored() {
    let s = sandbox(json!({
        "state":"archived","keptInCloud":true,"cloudRecovery":true,
        "workspaceId":"work","placeholderPending":true
    }));
    assert!(!s.actions().contains(&Lifecycle::Restore));
}

#[test]
fn pause_acknowledgement_survives_polling_until_confirmed_or_timed_out() {
    let now = "2026-01-01T00:00:00Z".parse().unwrap();
    let mut pending = sandbox(json!({}));
    pending.requested_pause(now);
    let mut refreshed = sandbox(json!({}));
    assert!(refreshed.reconcile(&pending, now + chrono::Duration::seconds(2)));
    assert!(refreshed.transitioning());
    assert!(!refreshed.active());
    assert!(refreshed.actions().is_empty());
    let mut paused = sandbox(json!({"power":"paused"}));
    assert!(paused.reconcile(&refreshed, now + chrono::Duration::seconds(4)));
    assert!(paused.actions().contains(&Lifecycle::Wake));
    let mut stale = sandbox(json!({}));
    assert!(!stale.reconcile(&refreshed, now + chrono::Duration::minutes(2)));
    assert!(stale.active());
}

#[test]
fn post_setup_prefers_the_remote_workspace_or_project_and_checks_the_live_device() {
    use crate::{RemoteDestination, cloud::Presence, machine::ServerInfo};
    let info: ServerInfo = from_value(json!({
        "id":"home","cloudDeviceId":"owner","platform":"linux","name":"Home","version":"0"
    }))
    .unwrap();
    let mut presence: Presence = from_value(json!({"machines":[
        {"name":"Home","deviceId":"owner","serverId":"home","online":true},
        {"name":"Sandbox","deviceId":"device","serverId":"server","online":true,"tunnel":{"directAddrs":[]},"ephemeral":{"provider":"daytona","ownerDeviceId":"owner"}}
    ]})).unwrap();
    let ready = sandbox(json!({"workspaceId":"work"}));
    assert_eq!(
        ready.verified_device(&info, &presence).unwrap().device_id,
        "device"
    );
    assert_eq!(
        ready.project_destination(),
        Some(RemoteDestination::Workspace {
            sandbox_id: "box".into(),
            workspace_id: "work".into()
        })
    );
    assert_eq!(
        sandbox(json!({})).project_destination(),
        Some(RemoteDestination::Project {
            sandbox_id: "box".into(),
            project_id: "remote".into()
        })
    );
    assert!(
        sandbox(json!({"remoteProjectId":null}))
            .project_destination()
            .is_none()
    );
    for changed in [
        json!({"power":"paused"}),
        json!({"state":"syncing"}),
        json!({"deviceId":"different"}),
        json!({"provider":"e2b"}),
        json!({"machineId":"different"}),
        json!({"machineId":null,"deviceId":null}),
    ] {
        assert!(sandbox(changed).verified_device(&info, &presence).is_none());
    }
    presence.machines[1].online = false;
    assert!(ready.verified_device(&info, &presence).is_none());
    presence.machines[1].online = true;
    presence.machines[1].ephemeral = None;
    assert!(ready.verified_device(&info, &presence).is_none());
}

#[test]
fn setup_durations_reject_out_of_order_timestamps() {
    let s = sandbox(json!({"steps":[{"stage":"clone","startedAt":"2026-01-01T00:00:00Z"}]}));
    let step = &s.steps[0];
    assert_eq!(
        step.elapsed("2026-01-01T00:01:03Z".parse().unwrap())
            .as_deref(),
        Some("1m 03s")
    );
    assert_eq!(step.elapsed("2025-12-31T23:59:00Z".parse().unwrap()), None);
}
