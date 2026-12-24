use super::*;

#[tokio::test]
async fn directory_sends_do_not_require_a_server_or_worktree_id() {
    let client = Client::new("http://localhost:0", None).unwrap();
    let project = Selection {
        id: "project".into(),
        name: "project".into(),
        new_worktree: false,
    };
    assert_eq!(prepare(&client, &project, "").await.unwrap(), None);
    assert!(
        prepare_worktree_with_log(&client, &project, "", WorktreeAttempt::New, |_| panic!(
            "Unexpected setup output"
        ))
        .await
        .unwrap()
        .is_none()
    );
}

#[test]
fn setup_only_yields_the_servers_final_worktree_name() {
    let result = |body| {
        serde_json::from_value::<Setup>(body)
            .unwrap()
            .outcome("p", "wt")
    };
    let running = json!({ "worktreeId": "wt", "state": "running" });
    assert_eq!(result(running).unwrap(), None);

    let failed = json!({ "worktreeId": "wt", "state": "failed", "message": "Base missing" });
    let failure = result(failed).unwrap_err();
    assert_eq!(failure.to_string(), "Base missing");
    assert!(failure.is::<WorktreeSetupFailure>());

    let unrelated = json!({"worktreeId":"other","state":"failed","message":"Base missing"});
    assert!(!result(unrelated).unwrap_err().is::<WorktreeSetupFailure>());

    let completed = json!({
        "worktreeId": "WT", "state": "completed",
        "worktree": { "id": "wt", "projectId": "P", "name": "prawn-2", "branch": "codevisor/prawn-2", "path":r"D:\dev\worktrees\prawn-2" }
    });
    assert_eq!(
        result(completed.clone()).unwrap(),
        Some(PreparedWorktree {
            name: "prawn-2".into(),
            path: r"D:\dev\worktrees\prawn-2".into()
        })
    );

    for field in [
        "/worktreeId",
        "/worktree/id",
        "/worktree/projectId",
        "/worktree/name",
        "/worktree/path",
    ] {
        let mut mismatch = completed.clone();
        *mismatch.pointer_mut(field).unwrap() = json!("");
        assert!(result(mismatch).is_err(), "{field}");
    }
}

pub(super) const JOB: Job<'static> = Job {
    attempt: WorktreeAttempt::New,
    project: "p",
    id: "wt",
};

pub(super) fn running() -> Setup {
    serde_json::from_value(json!({"worktreeId":"wt", "state":"running"})).unwrap()
}

pub(super) fn completed() -> Setup {
    serde_json::from_value(json!({
        "worktreeId":"wt", "state":"completed",
        "worktree":{"id":"wt","projectId":"P","serverId":"server","name":"lagoon","path":"/srv/wt/lagoon"}
    }))
    .unwrap()
}

fn server_error(status: StatusCode) -> anyhow::Error {
    ServerError {
        status,
        message: "Server response".into(),
    }
    .into()
}

#[tokio::test]
async fn losing_the_event_stream_waits_for_the_poll_interval_and_can_be_cancelled() {
    let (tx, mut rx) = mpsc::channel(1);
    drop(tx);
    let mut requests = Vec::new();
    {
        let follow = JOB.follow(
            |request| {
                requests.push(request.operation);
                std::future::ready(if requests.len() == 1 {
                    Ok(running())
                } else {
                    Ok(completed())
                })
            },
            &mut rx,
        );
        tokio::pin!(follow);
        assert!(futures_util::poll!(&mut follow).is_pending());
    }
    assert_eq!(requests, [Operation::Start]);
}

#[tokio::test]
async fn a_lost_synchronous_create_response_never_reissues_the_creation_request() {
    let (_tx, mut rx) = mpsc::channel(1);
    let mut operations = Vec::new();
    let result = JOB
        .follow(
            |request| {
                operations.push(request.operation);
                let error = match operations.len() {
                    1 => server_error(StatusCode::NOT_FOUND),
                    2 => std::io::Error::from(std::io::ErrorKind::ConnectionReset).into(),
                    _ => panic!("Repeated synchronous creation"),
                };
                std::future::ready(Err(error))
            },
            &mut rx,
        )
        .await;
    let error = result.unwrap_err();
    assert!(error.is::<std::io::Error>());
    assert!(!error.is::<WorktreeSetupFailure>());
    assert_eq!(operations, [Operation::Start, Operation::Create]);
}

#[tokio::test]
async fn resuming_a_known_worktree_never_restarts_a_running_or_failed_setup() {
    let job = Job {
        attempt: WorktreeAttempt::Resume,
        ..JOB
    };
    let failure = serde_json::from_value(json!({
        "worktreeId":"wt","state":"failed","message":"Invalid upstream"
    }))
    .unwrap();
    for (replies, success) in [(vec![running(), completed()], true), (vec![failure], false)] {
        let (tx, mut rx) = mpsc::channel(1);
        tx.try_send(()).unwrap();
        let mut replies = replies.into_iter();
        let result = job
            .follow(
                |request| {
                    assert_eq!(request.operation, Operation::Status);
                    assert_eq!(request.id, "wt");
                    std::future::ready(Ok(replies.next().unwrap()))
                },
                &mut rx,
            )
            .await;
        if success {
            assert_eq!(result.unwrap().name, "lagoon");
        } else {
            assert!(result.unwrap_err().is::<WorktreeSetupFailure>());
        }
        assert!(replies.next().is_none());
    }
}

#[tokio::test]
async fn resuming_an_unsent_checkpoint_starts_only_the_saved_job() {
    let job = Job {
        attempt: WorktreeAttempt::Resume,
        ..JOB
    };
    let (_tx, mut rx) = mpsc::channel(1);
    let mut calls = Vec::new();
    let tree = job
        .follow(
            |request| {
                calls.push((request.operation, request.id));
                std::future::ready(match calls.len() {
                    1 => Err(server_error(StatusCode::NOT_FOUND)),
                    2 => Ok(completed()),
                    _ => panic!("Duplicate setup request"),
                })
            },
            &mut rx,
        )
        .await
        .unwrap();
    assert_eq!(tree.name, "lagoon");
    assert_eq!(calls, [(Operation::Status, "wt"), (Operation::Start, "wt")]);
}

#[tokio::test]
async fn missing_status_after_connection_loss_restarts_with_the_same_id() {
    let mut replies = [
        Err(std::io::Error::from(std::io::ErrorKind::ConnectionReset).into()),
        Err(server_error(StatusCode::NOT_FOUND)),
        Ok(running()),
        Err(std::io::Error::from(std::io::ErrorKind::TimedOut).into()),
        Ok(completed()),
    ]
    .into_iter();
    let (tx, mut rx) = mpsc::channel(3);
    for _ in 0..3 {
        tx.try_send(()).unwrap();
    }
    let mut requests = Vec::new();
    let tree = JOB
        .follow(
            |request| {
                requests.push((request.path, request.id));
                std::future::ready(replies.next().expect("Unexpected additional request"))
            },
            &mut rx,
        )
        .await
        .unwrap();
    let start = "/v1/projects/p/worktree-setups";
    let status = "/v1/projects/p/worktree-setups/wt";
    assert_eq!(
        requests,
        [start, status, start, status, status].map(|path| (path.into(), "wt"))
    );
    assert_eq!(tree.name, "lagoon");
    assert_eq!(tree.path, "/srv/wt/lagoon");
}

#[tokio::test]
async fn only_a_missing_start_route_falls_back_to_synchronous_creation() {
    for status in [
        StatusCode::NOT_FOUND,
        StatusCode::FORBIDDEN,
        StatusCode::UNPROCESSABLE_ENTITY,
    ] {
        let (_tx, mut rx) = mpsc::channel(1);
        let mut calls = Vec::new();
        let result = JOB
            .follow(
                |request| {
                    let first = calls.is_empty();
                    calls.push((request.path, request.id));
                    std::future::ready(if first {
                        Err(server_error(status))
                    } else {
                        Ok(completed())
                    })
                },
                &mut rx,
            )
            .await;
        if status == StatusCode::NOT_FOUND {
            assert_eq!(result.unwrap().name, "lagoon");
            assert_eq!(
                calls,
                [
                    ("/v1/projects/p/worktree-setups".into(), "wt"),
                    ("/v1/projects/p/worktrees".into(), "wt")
                ]
            );
        } else {
            assert_eq!(
                result
                    .unwrap_err()
                    .downcast_ref::<ServerError>()
                    .unwrap()
                    .status,
                status
            );
            assert_eq!(calls.len(), 1);
        }
    }
}
