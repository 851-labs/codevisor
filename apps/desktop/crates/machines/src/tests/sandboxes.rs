use crate::{
    MachineRequest, RemoteAccess, RemoteDestination,
    api::Data,
    cloud::{Consent, Presence},
    machine::ServerInfo,
    sandbox::{Lifecycle, Sandbox},
    sandbox_api::Source,
};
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

fn runner(extra: Value) -> Sandbox {
    let mut fields = json!({
        "runner":{"projectId":"managed","accountId":"codex-account","archiveBase":"archive"},
        "createdOn":"codevisor-cloud","platform":"linux","machineId":"cloud:device",
        "remoteProjectId":null,"defersWorkspace":true
    });
    fields
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    let mut record = sandbox(fields);
    record.source = Source::Cloud;
    record
}

fn account() -> Data {
    Data {
        info: Some(
            from_value(json!({
                "id":"home","cloudDeviceId":"owner","machineId":"installation",
                "name":"Home","platform":"darwin","version":"1"
            }))
            .unwrap(),
        ),
        presence: from_value(json!({"machines":[
            {"name":"Home","deviceId":"owner","serverId":"home","online":true},
            {"name":"Runner","deviceId":"device","online":true,"tunnel":{},
                "ephemeral":{"provider":"daytona","ownerDeviceId":"codevisor-cloud"}},
            {"name":"Server","deviceId":"full","serverId":"server","online":true,"tunnel":{},
                "ephemeral":{"provider":"daytona","ownerDeviceId":"codevisor-cloud"}}
        ]}))
        .unwrap(),
        consent: Some(Consent {
            agreed: true,
            statement_version: Consent::VERSION,
        }),
        ..Data::default()
    }
}

#[test]
fn machines_discovers_runners_through_their_cloud_records_without_promoting_guests_to_hosts() {
    let mut data = account();
    data.set_roster(vec![data.info.as_ref().unwrap().current()]);
    let mut forwarded = runner(json!({"id":"forwarded"}));
    forwarded.source = Source::Server;
    let full = runner(json!({
        "id":"hosted","deviceId":"full","machineId":"server","runner":null,"remoteProjectId":"remote"
    }));
    data.set_runners(vec![
        runner(json!({})),
        forwarded,
        full.clone(),
        runner(json!({"id":"wrong-owner","createdOn":"owner"})),
        runner(json!({"id":"wrong-provider","provider":"e2b"})),
        runner(json!({"id":"other","machineId":"cloud:another"})),
        runner(json!({"id":"archived","state":"archived"})),
    ]);
    assert_eq!(data.sandboxes.len(), 1);
    assert_eq!(data.sandboxes[0].id, "box");
    assert_eq!(data.machines.len(), 1);
    assert!(data.current().is_some());
    let info = data.info.as_ref().unwrap();
    let desktop = RemoteDestination::SandboxDesktop {
        sandbox_id: "hosted".into(),
    };
    assert_eq!(
        full.verified_open(&full, info, &data.presence, &desktop)
            .unwrap(),
        "full"
    );
}

#[test]
fn an_empty_runner_targets_the_managed_project_and_reentry_respects_the_claim() {
    let data = account();
    let info = data.info.as_ref().unwrap();
    let empty = runner(json!({}));
    let claimed = runner(json!({"workspaceId":"work","remoteProjectId":"managed"}));
    let project = RemoteDestination::Project {
        sandbox_id: "box".into(),
        project_id: "managed".into(),
    };
    let workspace = RemoteDestination::Workspace {
        sandbox_id: "box".into(),
        workspace_id: "work".into(),
    };
    for (record, target) in [(&empty, &project), (&claimed, &workspace)] {
        let destination = record.project_destination().unwrap();
        assert_eq!(&destination, target);
        let device = record
            .verified_open(record, info, &data.presence, &destination)
            .unwrap();
        assert_eq!(
            RemoteAccess::default().request(&device, destination),
            MachineRequest::OpenRemote {
                device_id: "device".into(),
                destination: target.clone()
            }
        );
    }
    assert!(
        empty
            .verified_open(&claimed, info, &data.presence, &project)
            .is_err()
    );
    let desktop = RemoteDestination::SandboxDesktop {
        sandbox_id: "box".into(),
    };
    assert!(
        empty
            .verified_open(&empty, info, &data.presence, &desktop)
            .is_err()
    );
}

#[test]
fn runner_open_rejects_replacements_and_unavailable_devices_even_with_a_matching_workspace() {
    let mut data = account();
    let info = data.info.as_ref().unwrap();
    let reviewed = runner(json!({"workspaceId":"work"}));
    let destination = reviewed.project_destination().unwrap();
    for patch in [
        json!({"runner":null,"remoteProjectId":"managed"}),
        json!({"runner":{"projectId":"different"}}),
        json!({"remoteProjectId":"different"}),
        json!({"createdAt":"other"}),
        json!({"deviceId":"full","machineId":"server"}),
        json!({"state":"destroying"}),
        json!({"power":"paused"}),
        json!({"power":"waking"}),
        json!({"placeholderPending":true}),
    ] {
        let mut current = runner(patch.clone());
        current.workspace_id = Some("work".into());
        assert!(
            reviewed
                .verified_open(&current, info, &data.presence, &destination)
                .is_err(),
            "{patch}"
        );
    }
    let open =
        |presence: &Presence| reviewed.verified_open(&reviewed, info, presence, &destination);
    assert!(open(&data.presence).is_ok());
    data.presence.machines[1].online = false;
    assert!(open(&data.presence).is_err());
    data.presence.machines[1].online = true;
    data.presence.machines[1].tunnel = None;
    assert!(open(&data.presence).is_err());
}

#[test]
fn only_a_verified_binding_allows_reentry_on_the_current_runner() {
    let data = account();
    let mut info: ServerInfo = from_value(json!({
        "id":"device","cloudDeviceId":"device","runnerSandbox":"box","kind":"remote",
        "platform":"linux","name":"Sandbox","version":"1",
        "features":["canonical-chat-v1","session-event-stream-v1","transcript-pagination-v1"]
    }))
    .unwrap();
    let record = runner(json!({"workspaceId":"work"}));
    let verify = |info: &ServerInfo| record.verify_runner(info, &data.presence, "managed");
    assert!(record.verified_device(&info, &data.presence).is_none());
    assert!(verify(&info).is_err());
    info.runner_sandbox = Some("different".into());
    assert!(verify(&info).is_err());
    info.runner_sandbox = Some("box".into());
    verify(&info).unwrap();
    assert!(
        record
            .verify_runner(&info, &data.presence, "local")
            .is_err()
    );
    let target = record.project_destination().unwrap();
    assert_eq!(
        record
            .verified_open(&record, &info, &data.presence, &target)
            .unwrap(),
        "device"
    );
}

#[test]
fn an_existing_runner_claim_is_idempotent_and_saved_work_cannot_be_reassigned() {
    let workspace = crate::reservation::workspace_id("WORK").unwrap();
    let empty = runner(json!({}));
    assert!(empty.needs_runner_claim(&workspace).unwrap());
    let linked = runner(json!({"workspaceId":"work","hasSavedChats":true}));
    assert!(!linked.needs_runner_claim(&workspace).unwrap());
    assert!(linked.needs_runner_claim("another").is_err());
    for patch in [
        json!({"defersWorkspace":false}),
        json!({"hasSavedWork":true}),
        json!({"hasSavedChats":true}),
        json!({"restoresWorkspace":true}),
        json!({"agentId":"agent"}),
    ] {
        assert!(runner(patch).needs_runner_claim(&workspace).is_err());
    }
}

#[test]
fn runner_discovery_requires_consent_and_verified_account_and_provider_ownership() {
    let mut denied = account();
    denied.set_runners(vec![runner(json!({}))]);
    assert_eq!(denied.sandboxes.len(), 1);
    denied.consent.as_mut().unwrap().agreed = false;
    let mut wrong_account = account();
    wrong_account.info.as_mut().unwrap().cloud_device_id = Some("stranger".into());
    let mut wrong_owner = account();
    wrong_owner.presence.machines[1]
        .ephemeral
        .as_mut()
        .unwrap()
        .owner_device_id = Some("owner".into());
    for mut data in [denied, wrong_account, wrong_owner] {
        data.set_runners(vec![runner(json!({}))]);
        assert!(data.sandboxes.is_empty());
    }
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
