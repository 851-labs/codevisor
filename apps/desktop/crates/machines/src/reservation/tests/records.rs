use super::super::registration::Registration;
use super::*;
use crate::{cloud::Presence, machine::Roster};

#[test]
fn a_ready_device_must_be_an_ephemeral_guest_of_the_expected_owner() {
    let mut presence: Presence = from_value(json!({"machines":[
        {"serverId":"server","deviceId":"guest","name":"Guest","online":false,
        "ephemeral":{"provider":"daytona","ownerDeviceId":"codevisor-cloud"}}
    ]}))
    .unwrap();
    let guest = ready();
    let check = |presence: &Presence| Registration::in_cloud(&guest, presence, "codevisor-cloud");
    assert_eq!(check(&Presence::default()).unwrap(), Registration::Missing);
    assert_eq!(check(&presence).unwrap(), Registration::Offline);
    presence.machines[0].online = true;
    assert_eq!(check(&presence).unwrap(), Registration::Online);
    assert!(Registration::in_cloud(&guest, &presence, "wrong").is_err());
    let mut wrong = guest.clone();
    wrong.machine_id = Some("another".into());
    assert!(Registration::in_cloud(&wrong, &presence, "codevisor-cloud").is_err());
    presence.machines[0].ephemeral.as_mut().unwrap().provider = "tart".into();
    assert!(check(&presence).is_err());
    presence.machines[0].ephemeral = None;
    assert!(check(&presence).is_err());
}

#[test]
fn a_server_roster_must_identify_one_remote_sandbox_for_the_owner() {
    let machine = json!({"id":"cloud:guest","name":"Guest","online":true,"isCurrent":false,
        "ephemeral":{"provider":"daytona","ownerDeviceId":"codevisor-cloud"}});
    let roster: Roster = from_value(json!({"machines":[machine]})).unwrap();
    let guest = ready();
    let check = |roster: &Roster| Registration::in_roster(&guest, roster, "codevisor-cloud");
    assert_eq!(check(&roster).unwrap(), Registration::Online);
    let mut roster: Roster = from_value(json!({"machines":[machine,machine]})).unwrap();
    assert!(check(&roster).is_err());
    roster.machines.pop();
    roster.machines[0].is_current = true;
    assert!(check(&roster).is_err());
}

#[test]
fn invalid_ready_identifiers_never_reach_the_shell() {
    for (device, project) in [
        ("guest", ".."),
        ("other", "valid"),
        ("guest", "a/b"),
        ("", "valid"),
    ] {
        let mut guest = ready();
        guest.device_id = Some(device.into());
        guest.remote_project_id = Some(project.into());
        assert!(ReadySandbox::verified(&guest).is_err());
    }
}

#[test]
fn a_reservation_pins_the_runner_project_once_cloud_selects_it() {
    let mut request = request();
    request.sandbox_id.make_ascii_lowercase();
    let mut proof = confirm(record(json!({})), &request, ProjectSource::Composer).unwrap();
    let selected = record(json!({
        "state":"bootstrapping", "runner":{"projectId":"managed"}
    }));
    proof.observe(selected).unwrap();
    let guest = record(json!({
        "state":"ready", "deviceId":"guest", "machineId":"cloud:guest",
        "runner":{"projectId":"managed"}
    }));
    let ready = ReadySandbox::verified(proof.observe(guest.clone()).unwrap()).unwrap();
    assert_eq!(ready.remote_project_id, "managed");
    let mut changed = guest.clone();
    changed.runner.as_mut().unwrap().project_id = "other".into();
    assert!(proof.observe(changed).is_err());
    let mut changed = guest.clone();
    changed.runner = None;
    changed.remote_project_id = Some("managed".into());
    assert!(proof.observe(changed).is_err());
    let mut inconsistent = guest;
    inconsistent.remote_project_id = Some("local".into());
    assert!(ReadySandbox::verified(&inconsistent).is_err());
}

#[test]
fn final_cleanup_check_rejects_a_late_claim_new_device_or_replacement() {
    let mut request = request();
    request.sandbox_id.make_ascii_lowercase();
    let proof = confirm(record(json!({})), &request, ProjectSource::Composer).unwrap();
    let removal = proof.removal_candidate().unwrap();
    assert!(
        removal
            .verify(&record(json!({"state":"bootstrapping"})))
            .unwrap()
    );
    assert!(
        !removal
            .verify(&record(json!({"workspaceId":"work"})))
            .unwrap()
    );
    assert!(removal.verify(&ready()).is_err());
    assert!(
        removal
            .verify(&record(json!({"createdAt":"different"})))
            .is_err()
    );
}

#[test]
fn creation_defers_the_workspace_and_carries_only_the_selected_project_source() {
    let projects: Vec<crate::sandbox::Project> = from_value(json!([
        {"id":"other","name":"Ignored"},
        {"id":"project","name":"App","repoUrl":"https://example.invalid/app.git"}
    ]))
    .unwrap();
    let mut request = request();
    request.sandbox_id = "box".into();
    let body = request.deferred(&projects, "here").unwrap();
    body.verify_source(&record(
        json!({"repoUrl":"https://example.invalid/app.git"}),
    ))
    .unwrap();
    assert!(
        body.verify_source(&record(
            json!({"repoUrl":"https://example.invalid/other.git"})
        ))
        .is_err()
    );
    assert_eq!(
        serde_json::to_value(request.deferred(&projects, "here").unwrap()).unwrap(),
        json!({
            "id":"box", "profileId":"linux", "projectId":"project",
            "projectName":"App", "repoUrl":"https://example.invalid/app.git",
            "harnessId":"first", "releaseChannel":"alpha", "defersWorkspace":true
        })
    );
    request.harness_id = None;
    let mut scratch = projects;
    scratch[1].repo_url = None;
    scratch[1].is_scratch = true;
    assert!(request.deferred(&scratch, "here").is_err());
    scratch[1].locations =
        from_value(json!([{"serverId":"here","folderPath":"/scratch"}])).unwrap();
    assert!(request.deferred(&scratch, "elsewhere").is_err());
    let body = serde_json::to_value(request.deferred(&scratch, "here").unwrap()).unwrap();
    assert!(body.get("repoUrl").is_none() && body.get("harnessId").is_none());
    assert!(body.get("locations").is_none());
    scratch[1].repo_url = Some("file:///local".into());
    assert!(request.deferred(&scratch, "here").is_err());
    scratch[1].repo_url = None;
    scratch[0].id = "PROJECT".into();
    assert!(request.deferred(&scratch, "here").is_err());
    assert!(request.deferred(&[], "here").is_err());
}
