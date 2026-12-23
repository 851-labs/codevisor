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
    assert_eq!(result(failed).unwrap_err().to_string(), "Base missing");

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

const JOB: Job<'static> = Job {
    project: "p",
    id: "wt",
};

fn running() -> Setup {
    serde_json::from_value(json!({"worktreeId":"wt", "state":"running"})).unwrap()
}

fn completed() -> Setup {
    serde_json::from_value(json!({
        "worktreeId":"wt", "state":"completed",
        "worktree":{"id":"wt","projectId":"P","name":"lagoon","path":"/srv/wt/lagoon"}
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
    assert!(result.unwrap_err().is::<std::io::Error>());
    assert_eq!(operations, [Operation::Start, Operation::Create]);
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
        tx.try_send(Signal::Recheck).unwrap();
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

#[tokio::test]
async fn the_final_event_supplies_the_checkout_or_git_failure_without_polling() {
    for event in [
        json!({"kind":"worktree.created", "subjectId":"WT", "payload":{
            "id":"wt","projectId":"P","name":"lagoon-2","path":r"\\files\share\build #2"}}),
        json!({"kind":"worktree.setup", "subjectId":"wt", "payload":{
            "state":"failed", "worktreeId":"WT","projectId":"p","message":"Base unavailable"}}),
    ] {
        let signal = events::decode(&serde_json::to_vec(&event).unwrap(), JOB).unwrap();
        let (tx, mut rx) = mpsc::channel(1);
        tx.try_send(signal).unwrap();
        let result = JOB
            .follow(
                |request| {
                    assert_eq!(request.operation, Operation::Start);
                    std::future::ready(Ok(running()))
                },
                &mut rx,
            )
            .await;
        if event["kind"] == "worktree.created" {
            let tree = result.unwrap();
            assert_eq!(tree.name, "lagoon-2");
            assert_eq!(tree.path, r"\\files\share\build #2");
        } else {
            assert_eq!(result.unwrap_err().to_string(), "Base unavailable");
        }
    }
}

#[test]
fn progress_and_events_from_other_checkouts_cannot_complete_a_send() {
    for event in [
        json!({"kind":"worktree.setup","subjectId":"wt","payload":{"state":"completed"}}),
        json!({"kind":"worktree.setup","subjectId":"other","payload":{"state":"failed"}}),
        json!({"kind":"worktree.setup","subjectId":"wt","payload":{"state":"failed","projectId":"other"}}),
        json!({"kind":"worktree.created","subjectId":"wt","payload":{"id":"other","projectId":"p","name":"lagoon","path":"/src"}}),
        json!({"kind":"worktree.created","subjectId":"wt","payload":{"id":"wt","projectId":"another","name":"lagoon","path":"/src"}}),
        json!({"kind":"project.setup","subjectId":"wt","payload":{"state":"failed"}}),
    ] {
        assert!(
            events::decode(&serde_json::to_vec(&event).unwrap(), JOB).is_none(),
            "{event}"
        );
    }
    assert!(matches!(
        events::decode(br#"{"kind":"snapshot_required"}"#, JOB),
        Some(Signal::Recheck)
    ));
}
