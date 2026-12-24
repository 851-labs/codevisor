use super::*;

fn pending(record: Sandbox) -> Reservation<Script> {
    let (mut reservation, _) = fixture(false);
    reservation.progress.get_mut().phase = Phase::Pending(None);
    reservation.service.current.replace(record);
    reservation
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
