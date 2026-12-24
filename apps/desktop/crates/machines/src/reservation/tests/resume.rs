use super::*;

fn pending(record: Sandbox) -> Reservation<Script> {
    let (mut reservation, _) = fixture(false);
    reservation.progress.get_mut().phase = Phase::Pending(None);
    reservation.service.current.replace(record);
    reservation
}

fn runner(device: &str, previous: &[&str], patch: Value) -> Sandbox {
    let mut fields = json!({
        "state":"ready", "platform":"linux", "workspaceId":"work",
        "createdAt":format!("2025-03-14T10:00:{:02}Z", previous.len()),
        "providerMachineId":format!("vm-{device}"),
        "deviceId":device, "machineId":format!("cloud:{device}"),
        "previousDeviceIds":previous, "cloudRecovery":!previous.is_empty(),
        "runner":{"projectId":"managed","accountId":"codex"},
        "remoteProjectId":"managed"
    });
    fields
        .as_object_mut()
        .unwrap()
        .extend(patch.as_object().unwrap().clone());
    record(fields)
}

#[tokio::test]
async fn a_claimed_runner_tracks_cloud_replacements_without_repeating_the_claim() {
    let (reservation, created) = fixture(false);
    assert!(created.send(Ok(record(json!({})))).is_ok());
    let service = &reservation.service;
    service
        .current
        .replace(runner("guest", &[], json!({"workspaceId":null})));
    service
        .response
        .replace(Some(runner("guest", &[], json!({}))));
    let first = reservation.wait(Some("WORK")).await.unwrap();
    assert_eq!(first.device_id, "guest");

    service.current.replace(runner("guest", &[], json!({})));
    service.registered.set(false);
    assert!(reservation.resume("work").await.is_err());
    assert!(reservation.poll("work").await.is_err());
    service.registered.set(true);
    assert_eq!(
        reservation.poll("work").await.unwrap().as_ref(),
        Some(&first)
    );

    service
        .current
        .replace(runner("replacement", &["guest"], json!({})));
    assert!(reservation.advance(None).await.is_err());
    assert!(reservation.resume("other").await.is_err());
    assert!(reservation.poll("other").await.is_err());
    service.registered.set(false);
    assert!(reservation.poll("work").await.is_err());
    assert!(reservation.resume("work").await.is_err());
    service.registered.set(true);
    reservation.resume("work").await.unwrap();
    service.current.replace(runner("guest", &[], json!({})));
    assert!(reservation.poll("work").await.is_err());
    service.current.replace(runner(
        "latest",
        &["guest", "replacement", "middle"],
        json!({}),
    ));
    let latest = reservation.wait(Some("work")).await.unwrap();
    assert_eq!(latest.sandbox_id, first.sandbox_id);
    assert_eq!(latest.remote_project_id, first.remote_project_id);
    assert_eq!(latest.device_id, "latest");
    assert_eq!(reservation.poll("WORK").await.unwrap(), Some(latest));
    service.missing.set(true);
    assert!(reservation.poll("work").await.is_err());
    reservation.cancel().await.unwrap();
    assert_eq!(service.requests.borrow().len(), 1);
    assert_eq!(service.claims.borrow().as_slice(), ["work"]);
    assert_eq!(service.deletes.get(), 0);
}

#[tokio::test]
async fn a_saved_runner_requires_the_same_claim_and_device_history_on_every_handoff() {
    let reservation = pending(runner("guest", &[], json!({})));
    let service = &reservation.service;
    reservation.resume("work").await.unwrap();
    for patch in [
        json!({"id":"other"}),
        json!({"workspaceId":"other"}),
        json!({"workspaceId":null}),
        json!({"projectId":"other"}),
        json!({"remoteProjectId":"other"}),
        json!({"runner":{"projectId":"other","accountId":"codex"},"remoteProjectId":"other"}),
        json!({"runner":{"projectId":"managed","accountId":"different"}}),
        json!({"runner":null}),
        json!({"profileId":"other"}),
        json!({"accountId":"other"}),
        json!({"createdOn":"other"}),
        json!({"provider":"e2b"}),
        json!({"releaseChannel":"stable"}),
        json!({"repoUrl":"https://example.invalid/other"}),
        json!({"state":"destroying"}),
        json!({"power":"paused"}),
        json!({"replacingDevice":"guest"}),
        json!({"previousDeviceIds":[]}),
        json!({"previousDeviceIds":["unrelated"]}),
        json!({"previousDeviceIds":["guest","replacement"]}),
        json!({"machineId":"cloud:other"}),
    ] {
        service
            .current
            .replace(runner("replacement", &["guest"], patch.clone()));
        assert!(reservation.poll("work").await.is_err(), "{patch}");
    }
    let mut forwarded = runner("replacement", &["guest"], json!({}));
    forwarded.source = Source::Server;
    service.current.replace(forwarded);
    assert!(reservation.resume("work").await.is_err());
    service
        .current
        .replace(runner("guest", &[], json!({"createdAt":"different"})));
    assert!(reservation.poll("work").await.is_err());
    service
        .current
        .replace(runner("replacement", &["guest"], json!({})));
    assert_eq!(
        reservation.wait(Some("work")).await.unwrap().device_id,
        "replacement"
    );
    reservation.cancel().await.unwrap();
    assert!(service.claims.borrow().is_empty());
    assert!(service.requests.borrow().is_empty());
    assert_eq!(service.deletes.get(), 0);
}

#[tokio::test]
async fn a_runner_change_during_registration_requires_fresh_verification() {
    let reservation = pending(runner("guest", &[], json!({})));
    reservation.resume("work").await.unwrap();
    let service = &reservation.service;
    let (release, waiting) = oneshot::channel();
    service.release_registration.replace(Some(waiting));
    let mut handoff = std::pin::pin!(reservation.poll("work"));
    tokio::select! {
        result = &mut handoff => panic!("unexpected handoff {result:?}"),
        _ = service.registering.notified() => {}
    }
    service
        .current
        .replace(runner("new", &["guest"], json!({})));
    release.send(()).unwrap();
    assert!(handoff.await.is_err());
    assert_eq!(
        reservation.poll("work").await.unwrap().unwrap().device_id,
        "new"
    );
    assert!(service.claims.borrow().is_empty());
}

#[test]
fn a_hosted_vm_has_to_belong_to_the_original_server() {
    let mut request = request();
    request.sandbox_id.make_ascii_lowercase();
    let mut profile = profile();
    profile.provider = "tart".into();
    profile.runs_in_cloud = false;
    profile.host_machine_id = Some("studio".into());
    let mut saved = record(json!({"provider":"tart","createdOn":"studio"}));
    saved.source = Source::Server;
    let restore = |owner: &str| {
        Confirmed::restored(
            saved.clone(),
            &request,
            &profile,
            Source::Server,
            owner,
            "work",
        )
    };
    assert!(restore("other").is_err());
    assert!(restore("studio").unwrap().removal_candidate().is_none());
}

#[tokio::test]
async fn cancelling_runner_revalidation_withholds_the_device_and_preserves_the_claim() {
    let reservation = pending(runner("guest", &[], json!({})));
    reservation.resume("work").await.unwrap();
    let service = &reservation.service;
    service
        .current
        .replace(runner("new", &["guest"], json!({})));
    let (release, waiting) = oneshot::channel();
    service.release_registration.replace(Some(waiting));
    let mut handoff = std::pin::pin!(reservation.poll("work"));
    tokio::select! {
        result = &mut handoff => panic!("unexpected handoff {result:?}"),
        _ = service.registering.notified() => {}
    }
    let (cancel, _, result) = tokio::join!(biased;
        reservation.cancel(),
        async { release.send(()).unwrap() },
        handoff,
    );
    cancel.unwrap();
    assert!(result.is_err());
    assert!(reservation.resume("work").await.is_err());
    assert!(service.claims.borrow().is_empty());
    assert_eq!(service.deletes.get(), 0);
}

#[tokio::test]
async fn a_cached_full_server_cannot_turn_into_a_runner_on_retry() {
    let mut saved = ready();
    saved.workspace_id = Some("work".into());
    let reservation = pending(saved);
    reservation.resume("work").await.unwrap();
    let first = reservation.poll("work").await.unwrap().unwrap();
    reservation
        .service
        .current
        .replace(runner("new", &["guest"], json!({})));
    reservation.resume("work").await.unwrap();
    assert_eq!(reservation.poll("work").await.unwrap(), Some(first));
    assert!(reservation.poll("other").await.is_err());
}

#[test]
fn a_replacement_requires_a_live_runner_registration_from_the_cloud_owner() {
    use super::super::registration::Registration;
    use crate::cloud::Presence;
    let guest = runner("new", &["guest"], json!({}));
    let mut presence: Presence = from_value(json!({"machines":[
        {"deviceId":"new","name":"Runner","online":true,"tunnel":{},
         "ephemeral":{"provider":"daytona","ownerDeviceId":"codevisor-cloud"}}
    ]}))
    .unwrap();
    let check = |presence: &Presence| Registration::in_cloud(&guest, presence, "codevisor-cloud");
    assert_eq!(check(&presence).unwrap(), Registration::Online);
    presence.machines[0].server_id = Some("another-server".into());
    assert!(check(&presence).is_err());
    presence.machines[0].server_id = None;
    presence.machines[0].tunnel = None;
    assert_eq!(check(&presence).unwrap(), Registration::Offline);
    presence.machines[0]
        .ephemeral
        .as_mut()
        .unwrap()
        .owner_device_id = Some("other".into());
    assert!(check(&presence).is_err());
}

#[tokio::test]
async fn a_confirmed_workspace_resumes_without_creating_or_claiming_again() {
    let mut saved = ready();
    saved.workspace_id = Some("work".into());
    let reservation = pending(saved);
    assert!(reservation.poll("work").await.is_err());
    assert!(reservation.prewarm().await.is_err());
    let (first, second) = tokio::join!(reservation.resume("WORK"), reservation.resume("work"));
    first.unwrap();
    second.unwrap();
    assert!(reservation.resume("elsewhere").await.is_err());
    let handoff = reservation.poll("work").await.unwrap().unwrap();
    assert_eq!(handoff.sandbox_id, "box");
    assert_eq!(handoff.device_id, "guest");
    assert_eq!(handoff.remote_project_id, "remote");
    assert_eq!(reservation.poll("WORK").await.unwrap(), Some(handoff));
    reservation.cancel().await.unwrap();
    let service = &reservation.service;
    assert!(service.requests.borrow().is_empty());
    assert!(service.claims.borrow().is_empty());
    assert_eq!(service.deletes.get(), 0);
}

#[tokio::test]
async fn a_saved_prewarm_can_finish_and_claim_only_the_checkpointed_workspace() {
    let reservation = pending(record(json!({"state":"cloning"})));
    assert!(reservation.advance(None).await.is_err());
    reservation.resume("work").await.unwrap();
    assert!(reservation.advance(None).await.is_err());
    assert!(reservation.poll("other").await.is_err());
    assert!(reservation.poll("work").await.unwrap().is_none());
    let service = &reservation.service;
    service.current.replace(ready());
    let mut reply = ready();
    reply.workspace_id = Some("work".into());
    service.response.replace(Some(reply));
    assert!(reservation.poll("work").await.unwrap().is_some());
    assert!(reservation.poll("work").await.unwrap().is_some());
    assert!(service.requests.borrow().is_empty());
    assert_eq!(service.claims.borrow().as_slice(), ["work"]);
    assert_eq!(service.deletes.get(), 0);
}

#[tokio::test]
async fn missing_records_can_only_retry_the_original_lookup() {
    let reservation = pending(ready());
    let service = &reservation.service;
    service.missing.set(true);
    assert!(reservation.resume("work").await.is_err());
    assert!(reservation.poll("work").await.is_err());
    service.missing.set(false);
    assert!(reservation.resume("other").await.is_err());
    assert!(reservation.poll("other").await.is_err());
    let mut saved = ready();
    saved.workspace_id = Some("work".into());
    service.current.replace(saved);
    reservation.choose("first").await.unwrap();
    assert!(reservation.poll("work").await.unwrap().is_some());
    reservation.cancel().await.unwrap();
    assert!(service.requests.borrow().is_empty());
    assert!(service.claims.borrow().is_empty());
    assert_eq!(service.deletes.get(), 0);
}

#[tokio::test]
async fn recovery_rejects_changed_owners_sources_and_assignments_without_side_effects() {
    let mut wrong_source = ready();
    wrong_source.source = Source::Server;
    let mut wrong_workspace = ready();
    wrong_workspace.workspace_id = Some("other".into());
    for saved in [
        wrong_source,
        wrong_workspace,
        record(json!({"id":"another"})),
        record(json!({"createdOn":"another"})),
        record(json!({"projectId":"another"})),
        record(json!({"profileId":"another"})),
        record(json!({"accountId":"another"})),
        record(json!({"provider":"tart"})),
        record(json!({"releaseChannel":"stable"})),
        record(json!({"defersWorkspace":false})),
        record(json!({"hasSavedChats":true})),
        record(json!({"agentId":"another"})),
        record(json!({"state":"failed"})),
        record(json!({"state":"archived"})),
        record(json!({"state":"ready"})),
    ] {
        let reservation = pending(saved);
        assert!(reservation.resume("work").await.is_err());
        assert!(reservation.poll("work").await.is_err());
        reservation.cancel().await.unwrap();
        let service = &reservation.service;
        assert!(service.requests.borrow().is_empty());
        assert!(service.claims.borrow().is_empty());
        assert_eq!(service.deletes.get(), 0);
    }
}

#[tokio::test]
async fn even_a_fresh_handle_cannot_destroy_a_recovered_sandbox() {
    for failed in [false, true] {
        let (reservation, _) = fixture(false);
        reservation.resume("work").await.unwrap();
        let service = &reservation.service;
        if failed {
            service.current.replace(record(json!({"state":"failed"})));
            assert!(reservation.poll("work").await.is_err());
        }
        reservation.cancel().await.unwrap();
        assert_eq!(service.deletes.get(), 0);
        assert!(service.requests.borrow().is_empty());
    }
}
