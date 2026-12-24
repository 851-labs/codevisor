mod bots;
mod records;
mod resume;

use super::{identity::Removal, workspace::Next, *};
use crate::{ChatAvailability, sandbox::Sandbox, sandbox_api::Source};
use serde_json::{Value, from_value, json};
use std::{
    cell::{Cell, RefCell},
    time::Duration,
};
use tokio::sync::{Notify, oneshot};

fn request() -> SandboxRequest {
    SandboxRequest {
        sandbox_id: "BOX".into(),
        profile_id: "linux".into(),
        project_id: "PROJECT".into(),
        harness_id: Some("first".into()),
        release_channel: "alpha".into(),
    }
}

fn record(patch: Value) -> Sandbox {
    let mut body = json!({
        "id":"box", "profileId":"linux", "projectId":"project",
        "provider":"daytona", "accountId":"account", "name":"Sandbox",
        "createdAt":"2025-03-14T10:00:00Z", "createdOn":"codevisor-cloud",
        "releaseChannel":"alpha", "state":"creating", "defersWorkspace":true
    });
    body.as_object_mut()
        .unwrap()
        .extend(patch.as_object().unwrap().clone());
    let mut record: Sandbox = from_value(body).unwrap();
    record.source = Source::Cloud;
    record
}

fn ready() -> Sandbox {
    record(json!({
        "state":"ready", "deviceId":"guest", "machineId":"cloud:guest", "remoteProjectId":"remote"
    }))
}

fn profile() -> SandboxProfile {
    SandboxProfile {
        id: "linux".into(),
        name: "Linux".into(),
        provider: "daytona".into(),
        machine_noun: "sandbox".into(),
        account_id: Some("account".into()),
        account_name: None,
        host_machine_id: None,
        host_name: None,
        capability: None,
        runs_in_cloud: true,
        waits_for_send: false,
        availability: ChatAvailability::Available,
    }
}

fn confirm(record: Sandbox, request: &SandboxRequest, project: ProjectSource) -> Result<Confirmed> {
    Confirmed::created(
        record,
        request,
        &profile(),
        Source::Cloud,
        "codevisor-cloud",
        project,
    )
}

struct Script {
    started: Notify,
    create: RefCell<Option<oneshot::Receiver<Result<Sandbox>>>>,
    requests: RefCell<Vec<SandboxRequest>>,
    current: RefCell<Sandbox>,
    choices: RefCell<Vec<String>>,
    claims: RefCell<Vec<String>>,
    response: RefCell<Option<Sandbox>>,
    claiming: Notify,
    release_claim: RefCell<Option<oneshot::Receiver<()>>>,
    deletes: Cell<usize>,
    registered: Cell<bool>,
    registering: Notify,
    release_registration: RefCell<Option<oneshot::Receiver<()>>>,
    missing: Cell<bool>,
}

fn fixture(deferred: bool) -> (Reservation<Script>, oneshot::Sender<Result<Sandbox>>) {
    reservation(deferred, ProjectSource::Composer)
}

fn reservation(
    deferred: bool,
    project: ProjectSource,
) -> (Reservation<Script>, oneshot::Sender<Result<Sandbox>>) {
    let (send, receive) = oneshot::channel();
    let service = Script {
        started: Notify::new(),
        create: RefCell::new(Some(receive)),
        requests: RefCell::default(),
        current: RefCell::new(record(json!({}))),
        choices: RefCell::default(),
        claims: RefCell::default(),
        response: RefCell::default(),
        claiming: Notify::new(),
        release_claim: RefCell::default(),
        deletes: Cell::default(),
        registered: Cell::new(true),
        registering: Notify::new(),
        release_registration: RefCell::default(),
        missing: Cell::new(false),
    };
    (
        Reservation::new(service, request(), project, deferred, Phase::Draft).unwrap(),
        send,
    )
}

impl Service for Script {
    fn start(
        &self,
        request: SandboxRequest,
        project: ProjectSource,
        _: Arc<AtomicBool>,
    ) -> Creation {
        let response = self.create.take().expect("duplicate sandbox creation");
        self.requests.borrow_mut().push(request.clone());
        self.started.notify_one();
        desktop_core::spawn(async move { confirm(response.await??, &request, project).map(Some) })
    }

    async fn read(&self, id: &str) -> Result<Sandbox> {
        assert_eq!(id, "box");
        if self.missing.get() {
            return Err(ServerError {
                status: reqwest::StatusCode::NOT_FOUND,
                message: String::new(),
            }
            .into());
        }
        Ok(self.current.borrow().clone())
    }

    async fn resume(&self, request: &SandboxRequest, workspace: &str) -> Result<Confirmed> {
        let record = self.read(&request.sandbox_id).await?;
        Confirmed::restored(
            record,
            request,
            &profile(),
            Source::Cloud,
            "codevisor-cloud",
            workspace,
        )
    }

    async fn registered(&self, _: &Sandbox) -> Result<bool> {
        if let Some(resume) = self.release_registration.take() {
            self.registering.notify_one();
            resume.await?;
        }
        Ok(self.registered.get())
    }

    async fn choose(&self, id: &str, harness: &str) -> Result<Sandbox> {
        self.choices.borrow_mut().push(harness.to_owned());
        self.read(id).await
    }

    async fn claim(&self, id: &str, workspace: &str) -> Result<Sandbox> {
        assert_eq!(id, "box");
        self.claims.borrow_mut().push(workspace.to_owned());
        if let Some(resume) = self.release_claim.take() {
            self.claiming.notify_one();
            resume.await?;
        }
        self.response
            .take()
            .ok_or_else(|| anyhow!("Lost acknowledgement"))
    }

    async fn destroy(&self, removal: Removal<'_>) -> Result<()> {
        assert_eq!(removal.record().id, "box");
        if removal.verify(&self.current.borrow())? {
            self.deletes.set(self.deletes.get() + 1);
        }
        Ok(())
    }
}

#[tokio::test]
async fn sending_reuses_the_prewarm_waits_for_the_device_and_claims_one_stable_workspace() {
    let (reservation, created) = fixture(false);
    assert!(created.send(Ok(record(json!({})))).is_ok());
    let (selection, refresh) = tokio::join!(reservation.prewarm(), reservation.prewarm());
    selection.unwrap();
    refresh.unwrap();
    reservation.choose("first").await.unwrap();
    reservation.choose("second").await.unwrap();
    reservation.choose("second").await.unwrap();
    let service = &reservation.service;
    assert_eq!(service.choices.borrow().as_slice(), ["second"]);
    assert!(reservation.poll("WORK").await.unwrap().is_none());
    assert!(reservation.poll("other").await.is_err());

    service.current.replace(ready());
    service.registered.set(false);
    assert!(reservation.poll("work").await.unwrap().is_none());
    assert!(service.claims.borrow().is_empty());
    service.registered.set(true);
    let mut claimed = ready();
    claimed.workspace_id = Some("work".into());
    service.response.replace(Some(claimed));
    let (first, repeat) = tokio::join!(reservation.poll("work"), reservation.poll("WORK"));
    let expected = ReadySandbox {
        sandbox_id: "box".into(),
        device_id: "guest".into(),
        remote_project_id: "remote".into(),
    };
    assert_eq!(first.unwrap(), Some(expected.clone()));
    assert_eq!(repeat.unwrap(), Some(expected));
    reservation.cancel().await.unwrap();
    assert_eq!(service.requests.borrow().len(), 1);
    assert_eq!(service.claims.borrow().as_slice(), ["work"]);
    assert_eq!(service.deletes.get(), 0);
}

#[tokio::test]
async fn expensive_profiles_only_create_on_send_with_the_latest_agent() {
    let (reservation, created) = fixture(true);
    reservation.prewarm().await.unwrap();
    reservation.choose("changed").await.unwrap();
    assert!(reservation.service.requests.borrow().is_empty());
    assert!(created.send(Ok(record(json!({})))).is_ok());
    assert!(reservation.poll("work").await.unwrap().is_none());
    let requests = reservation.service.requests.borrow();
    assert_eq!(requests[0].harness_id.as_deref(), Some("changed"));
    assert!(reservation.service.choices.borrow().is_empty());
}

#[tokio::test]
async fn cancelling_during_preflight_or_after_removal_needs_no_delete() {
    let (mut early, _) = fixture(false);
    early.progress.get_mut().phase = Phase::Creating(desktop_core::spawn(async { Ok(None) }));
    early.cancel().await.unwrap();
    assert!(early.service.requests.borrow().is_empty());
    assert_eq!(early.service.deletes.get(), 0);

    let (gone, created) = fixture(false);
    assert!(created.send(Ok(record(json!({})))).is_ok());
    gone.prewarm().await.unwrap();
    gone.service.missing.set(true);
    gone.cancel().await.unwrap();
    gone.cancel().await.unwrap();
    assert_eq!(gone.service.deletes.get(), 0);
}

#[tokio::test]
async fn cancelling_a_dropped_prewarm_waits_for_the_creation_receipt_and_cleans_up_once() {
    let (reservation, created) = fixture(false);
    tokio::select! {
        result = reservation.prewarm() => panic!("unexpected creation result {result:?}"),
        _ = reservation.service.started.notified() => {}
    }
    let (cancelled, _) = tokio::join!(reservation.cancel(), async {
        assert!(created.send(Ok(record(json!({})))).is_ok());
    });
    cancelled.unwrap();
    reservation.cancel().await.unwrap();
    assert!(reservation.poll("work").await.is_err());
    assert_eq!(reservation.service.deletes.get(), 1);
}

#[tokio::test]
async fn rejected_or_unconfirmed_creations_never_authorize_cleanup() {
    for reply in [
        Err(anyhow!("Already exists")),
        Ok(record(json!({"id":"other"}))),
        Ok(record(json!({"projectId":"other"}))),
        Ok(record(json!({"profileId":"other"}))),
        Ok(record(json!({"accountId":"other"}))),
        Ok(record(json!({"createdOn":"other"}))),
        Ok(record(json!({"defersWorkspace":false}))),
        Ok(record(json!({"workspaceId":"other"}))),
        Ok(record(json!({"deviceId":"guest"}))),
        Ok(record(json!({"providerMachineId":"running"}))),
        Ok(record(json!({"releaseChannel":"stable"}))),
    ] {
        let (reservation, created) = fixture(false);
        assert!(created.send(reply).is_ok());
        assert!(reservation.prewarm().await.is_err());
        reservation.cancel().await.unwrap();
        assert_eq!(reservation.service.deletes.get(), 0);
    }
}

#[tokio::test]
async fn a_replaced_or_adopted_sandbox_is_never_destroyed() {
    for patch in [
        json!({"createdAt":"2025-03-14T10:00:01Z"}),
        json!({"workspaceId":"elsewhere"}),
        json!({"workspaceName":"saved"}),
        json!({"agentId":"another-agent"}),
        json!({"agent":{}}),
        json!({"keptInCloud":true}),
        json!({"power":"paused"}),
        json!({"state":"archived"}),
        json!({"hasSavedWork":true}),
    ] {
        let (reservation, created) = fixture(false);
        assert!(created.send(Ok(record(json!({})))).is_ok());
        reservation.prewarm().await.unwrap();
        reservation.service.current.replace(record(patch));
        let _ = reservation.cancel().await;
        assert_eq!(reservation.service.deletes.get(), 0);
    }
}

#[tokio::test]
async fn an_ambiguous_claim_is_reconciled_by_reading_the_same_workspace() {
    let (reservation, created) = fixture(false);
    assert!(created.send(Ok(record(json!({})))).is_ok());
    let service = &reservation.service;
    service.current.replace(ready());
    assert!(reservation.poll("work").await.is_err());
    service.current.borrow_mut().workspace_id = Some("work".into());
    let result = reservation.poll("work").await.unwrap().unwrap();
    assert_eq!(result.device_id, "guest");
    assert_eq!(service.claims.borrow().as_slice(), ["work"]);
    assert_eq!(service.deletes.get(), 0);
}

#[tokio::test]
async fn cancellation_during_claim_withholds_the_handoff_and_preserves_the_workspace() {
    let (reservation, created) = fixture(false);
    assert!(created.send(Ok(record(json!({})))).is_ok());
    let service = &reservation.service;
    service.current.replace(ready());
    let mut claimed = ready();
    claimed.workspace_id = Some("work".into());
    service.response.replace(Some(claimed));
    let (resume, waiting) = oneshot::channel();
    service.release_claim.replace(Some(waiting));
    let (poll, cancel) = tokio::join!(reservation.poll("work"), async {
        service.claiming.notified().await;
        let (cancel, _) = tokio::join!(biased; reservation.cancel(), async {
            resume.send(()).unwrap();
        });
        cancel
    });
    cancel.unwrap();
    assert!(poll.is_err());
    assert!(reservation.poll("work").await.is_err());
    assert_eq!(service.claims.borrow().as_slice(), ["work"]);
    assert_eq!(service.deletes.get(), 0);
}

#[tokio::test]
async fn a_bad_claim_receipt_cannot_redirect_the_chat_or_trigger_destruction() {
    let (reservation, created) = fixture(false);
    assert!(created.send(Ok(record(json!({})))).is_ok());
    let service = &reservation.service;
    service.current.replace(ready());
    let mut reply = ready();
    reply.remote_project_id = Some("different".into());
    reply.workspace_id = Some("work".into());
    service.response.replace(Some(reply));
    assert!(reservation.poll("work").await.is_err());
    reservation.cancel().await.unwrap();
    assert_eq!(service.deletes.get(), 0);
}

#[test]
fn long_clones_keep_running_and_get_a_fresh_device_registration_window() {
    let start = Instant::now();
    let deadline = start + Duration::from_secs(1800);
    let syncing = record(json!({"state":"syncing"}));
    let cloning = record(json!({"state":"cloning"}));
    let before = deadline - Duration::from_millis(1);
    let connected = deadline + Duration::from_secs(40);
    let expired = connected + Duration::from_secs(180);
    for target in [Some("work"), None] {
        let mut workspace = Workspace::Deferred;
        workspace.begin(target, start).unwrap();
        assert!(matches!(
            workspace.next(&syncing, before).unwrap(),
            Next::Wait
        ));
        workspace.begin(target, deadline).unwrap();
        assert!(matches!(
            workspace.next(&syncing, deadline).unwrap(),
            Next::Stop(_)
        ));

        let mut workspace = Workspace::Deferred;
        workspace.begin(target, start).unwrap();
        assert!(matches!(
            workspace.next(&cloning, deadline).unwrap(),
            Next::Wait
        ));
        assert!(matches!(
            workspace.next(&ready(), connected).unwrap(),
            Next::Ready(_)
        ));
        workspace.begin(target, expired).unwrap();
        assert!(matches!(
            workspace.next(&ready(), expired).unwrap(),
            Next::Stop(_)
        ));
    }
}

#[tokio::test]
async fn cancelling_before_send_never_starts_or_destroys_a_deferred_profile() {
    let (reservation, _created) = fixture(true);
    reservation.cancel().await.unwrap();
    assert!(reservation.wait(None).await.is_err());
    assert!(reservation.poll("work").await.is_err());
    assert!(reservation.service.requests.borrow().is_empty());
    assert_eq!(reservation.service.deletes.get(), 0);
}

#[tokio::test]
async fn setup_failures_close_the_reservation_and_only_retire_our_unclaimed_sandbox() {
    for target in [Some("work"), None] {
        let (reservation, created) = fixture(false);
        assert!(created.send(Ok(record(json!({})))).is_ok());
        let service = &reservation.service;
        service.current.replace(record(json!({"state":"failed"})));
        assert!(reservation.advance(target).await.is_err());
        assert!(reservation.advance(target).await.is_err());
        reservation.cancel().await.unwrap();
        assert_eq!(service.deletes.get(), 1);
        assert!(service.claims.borrow().is_empty());
    }
}
