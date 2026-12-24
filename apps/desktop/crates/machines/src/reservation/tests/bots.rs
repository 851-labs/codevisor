use super::*;

fn bot_record() -> Sandbox {
    record(json!({"projectName":"Helper"}))
}

fn bot_guest() -> Sandbox {
    let mut guest = ready();
    guest.project_name = Some("Helper".into());
    guest
}

fn bot_reservation(deferred: bool) -> (Reservation<Script>, oneshot::Sender<Result<Sandbox>>) {
    let project = ProjectSource::bot(&request(), " Helper ").unwrap();
    let (reservation, created) = reservation(deferred, project);
    reservation.service.current.replace(bot_record());
    (reservation, created)
}

fn ready_reservation() -> Reservation<Script> {
    let (reservation, created) = bot_reservation(true);
    assert!(created.send(Ok(bot_record())).is_ok());
    reservation.service.current.replace(bot_guest());
    reservation
}

fn hold_registration(service: &Script) -> oneshot::Sender<()> {
    let (resume, waiting) = oneshot::channel();
    service.release_registration.replace(Some(waiting));
    resume
}

#[test]
fn a_bot_sends_a_new_named_project_without_a_repository_or_workspace() {
    let mut request = request();
    request.sandbox_id = "box".into();
    request.project_id = "b2dd2f00-5140-4000-8000-000000000001".into();
    let ProjectSource::Bot(name) = ProjectSource::bot(&request, " Helper ").unwrap() else {
        panic!("expected a new bot project")
    };
    let body = serde_json::to_value(request.bot_project(&name)).unwrap();
    assert_eq!(
        body,
        json!({
            "id":"box", "profileId":"linux", "projectId":"b2dd2f00-5140-4000-8000-000000000001",
            "projectName":"Helper", "harnessId":"first", "releaseChannel":"alpha",
            "defersWorkspace":true
        })
    );
    assert!(ProjectSource::bot(&request, "  ").is_err());
    request.project_id = "../project".into();
    assert!(ProjectSource::bot(&request, "Helper").is_err());
}

#[tokio::test]
async fn deferred_start_waits_for_registration_then_links_the_guest_once() {
    let (reservation, created) = bot_reservation(true);
    let service = &reservation.service;
    reservation.prewarm().await.unwrap();
    reservation.choose("second").await.unwrap();
    assert!(reservation.resume("work").await.is_err());
    assert!(reservation.poll("work").await.is_err());
    assert!(service.requests.borrow().is_empty());

    assert!(created.send(Ok(bot_record())).is_ok());
    assert!(reservation.advance(None).await.unwrap().is_none());
    service.current.replace(bot_guest());
    service.registered.set(false);
    assert!(reservation.advance(None).await.unwrap().is_none());
    assert!(reservation.poll("work").await.is_err());
    service.registered.set(true);
    let started = reservation.wait(None).await.unwrap();
    assert_eq!(started.sandbox_id, "box");
    assert_eq!(started.device_id, "guest");
    assert_eq!(started.remote_project_id, "remote");
    assert_eq!(
        service.requests.borrow()[0].harness_id.as_deref(),
        Some("second")
    );
    assert!(service.claims.borrow().is_empty());
    assert!(reservation.choose("third").await.is_err());

    let mut claimed = bot_guest();
    claimed.workspace_id = Some("work".into());
    service.response.replace(Some(claimed));
    let (first, repeat) = tokio::join!(
        reservation.wait(Some("WORK")),
        reservation.wait(Some("work"))
    );
    assert_eq!(first.unwrap(), started);
    assert_eq!(repeat.unwrap(), started);
    assert!(reservation.wait(None).await.is_err());
    assert!(reservation.poll("elsewhere").await.is_err());
    reservation.cancel().await.unwrap();
    assert_eq!(service.requests.borrow().len(), 1);
    assert_eq!(service.claims.borrow().as_slice(), ["work"]);
    assert_eq!(service.deletes.get(), 0);
}

#[tokio::test]
async fn a_dropped_prewarm_and_repeated_starts_share_one_cancellable_reservation() {
    let (reservation, created) = fixture(false);
    let service = &reservation.service;
    tokio::select! {
        result = reservation.prewarm() => panic!("unexpected prewarm result {result:?}"),
        _ = service.started.notified() => {}
    }
    service.current.replace(ready());
    assert!(created.send(Ok(record(json!({})))).is_ok());
    let (first, second) = tokio::join!(reservation.wait(None), reservation.wait(None));
    assert_eq!(first.unwrap().device_id, "guest");
    assert_eq!(second.unwrap().device_id, "guest");
    reservation.cancel().await.unwrap();
    reservation.cancel().await.unwrap();
    assert!(reservation.wait(None).await.is_err());
    assert_eq!(service.requests.borrow().len(), 1);
    assert!(service.claims.borrow().is_empty());
    assert_eq!(service.deletes.get(), 1);
}

#[tokio::test]
async fn cancelling_during_registration_withholds_the_guest_and_cleans_up_once() {
    let reservation = ready_reservation();
    let service = &reservation.service;
    let release = hold_registration(service);
    let mut start = std::pin::pin!(reservation.wait(None));
    tokio::select! {
        result = &mut start => panic!("unexpected startup result {result:?}"),
        _ = service.registering.notified() => {}
    }
    let (cancel, _, result) = tokio::join!(biased;
        reservation.cancel(),
        async { release.send(()).unwrap() },
        start,
    );
    cancel.unwrap();
    assert!(result.is_err());
    assert!(service.claims.borrow().is_empty());
    assert_eq!(service.deletes.get(), 1);
}

#[tokio::test]
async fn adoption_or_replacement_during_verification_prevents_start_link_and_cleanup() {
    let mut adopted = bot_guest();
    adopted.workspace_id = Some("taken".into());
    let mut replaced = bot_guest();
    replaced.device_id = Some("different".into());
    replaced.machine_id = Some("cloud:different".into());
    let mut changed = bot_guest();
    changed.remote_project_id = Some("other".into());
    for guest in [adopted, replaced, changed] {
        for workspace in [None, Some("work")] {
            let reservation = ready_reservation();
            let service = &reservation.service;
            if workspace.is_some() {
                reservation.wait(None).await.unwrap();
            }
            let release = hold_registration(service);
            let mut pending = std::pin::pin!(reservation.wait(workspace));
            tokio::select! {
                result = &mut pending => panic!("unexpected handoff {result:?}"),
                _ = service.registering.notified() => {}
            }
            service.current.replace(guest.clone());
            release.send(()).unwrap();
            assert!(pending.await.is_err());
            if workspace.is_some() {
                service.current.replace(bot_guest());
            }
            let _ = reservation.cancel().await;
            assert!(service.claims.borrow().is_empty());
            assert_eq!(service.deletes.get(), 0);
        }
    }
}

#[tokio::test]
async fn a_failed_link_preserves_the_bot_and_only_retries_on_the_original_guest() {
    let reservation = ready_reservation();
    let service = &reservation.service;
    let started = reservation.wait(None).await.unwrap();
    service.current.borrow_mut().remote_project_id = Some("other".into());
    assert!(reservation.poll("work").await.is_err());
    assert!(service.claims.borrow().is_empty());
    service.current.replace(bot_guest());
    assert!(reservation.poll("other").await.is_err());
    assert!(reservation.wait(None).await.is_err());
    assert!(reservation.poll("work").await.is_err());
    service.current.borrow_mut().workspace_id = Some("work".into());
    assert_eq!(reservation.wait(Some("WORK")).await.unwrap(), started);
    assert_eq!(service.claims.borrow().as_slice(), ["work"]);
    assert_eq!(service.requests.borrow().len(), 1);
    assert_eq!(service.deletes.get(), 0);
}

#[tokio::test]
async fn unconfirmed_bot_projects_cannot_authorize_a_handoff_or_deletion() {
    for receipt in [
        record(json!({})),
        record(json!({"projectName":"other"})),
        record(json!({"projectName":"Helper","repoUrl":"https://example.invalid/other.git"})),
    ] {
        let (reservation, created) = bot_reservation(false);
        reservation.service.current.replace(bot_guest());
        assert!(created.send(Ok(receipt)).is_ok());
        assert!(reservation.wait(None).await.is_err());
        reservation.cancel().await.unwrap();
        assert_eq!(reservation.service.deletes.get(), 0);
    }
}

#[tokio::test]
async fn chat_only_runners_are_rejected_before_bot_delivery_and_remain_cancellable() {
    let reservation = ready_reservation();
    reservation.service.current.borrow_mut().runner =
        Some(from_value(json!({"projectId":"remote"})).unwrap());
    assert!(reservation.wait(None).await.is_err());
    reservation.cancel().await.unwrap();
    assert_eq!(reservation.service.deletes.get(), 1);
    assert!(reservation.service.claims.borrow().is_empty());
}
