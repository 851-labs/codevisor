use super::*;
use serde_json::{Value, json};
use std::future::ready;

#[tokio::test]
async fn remote_origins_and_loopback_relays_skip_local_startup() {
    for client in [
        Client::new("https://localhost.example.invalid", None).unwrap(),
        Client::remote("http://127.0.0.1:1", "fixture".into()).unwrap(),
    ] {
        assert!(matches!(probe(&client).await, Status::Direct));
    }
}

#[tokio::test]
async fn migration_progress_does_not_require_the_machine_endpoint_or_imply_readiness() {
    let mut report = health("migrating");
    let Status::Migrating(initial) = inspect(report.clone(), None).await else {
        panic!("expected an indeterminate upgrade")
    };
    assert_eq!(initial.total, 0);

    report["migration"] = json!({
        "id": "canonical-session-chat-v1", "name": "Updating chat history",
        "completed": 40, "total": 100
    });
    for (completed, expected) in [(40, 40), (100, 100), (120, 100), (-1, 0)] {
        report["migration"]["completed"] = json!(completed);
        let Status::Migrating(work) = inspect(report.clone(), None).await else {
            panic!("only the ready listener can admit a machine")
        };
        assert_eq!(work.id, "canonical-session-chat-v1");
        assert_eq!(work.name, "Updating chat history");
        assert_eq!((work.completed, work.total), (expected, 100));
    }
}

#[tokio::test]
async fn a_failed_upgrade_explains_the_recovery_without_echoing_private_details() {
    let mut report = health("failed");
    report["migration"] = json!({
        "id": "database-startup", "name": "Applying update", "completed": 0, "total": 0
    });
    for (error, detail) in [
        ("SQLITE_FULL at /fixture/private.db", "disk"),
        (
            "private.db already exists with different contents",
            "conflict",
        ),
        ("Unexpected failure in private.db", "server log"),
    ] {
        report["migration"]["error"] = json!(error);
        let Status::Failed(reason) = inspect(report.clone(), None).await else {
            panic!("expected an upgrade failure")
        };
        assert!(reason.contains("Applying update") && reason.contains(detail));
        assert!(!reason.contains("private.db"));
    }
    assert!(matches!(
        inspect(health("failed"), None).await,
        Status::Failed(_)
    ));
}

#[tokio::test]
async fn incomplete_health_cannot_advance_to_machine_identification() {
    for field in ["bootId", "processId", "database", "ok"] {
        let mut report = health("ready");
        report.as_object_mut().unwrap().remove(field).unwrap();
        assert!(matches!(inspect(report, None).await, Status::Failed(_)));
    }
}

#[tokio::test]
async fn a_replaced_boot_cannot_publish_progress_or_claim_the_machine() {
    for (field, value) in [("bootId", json!("another")), ("processId", json!(42))] {
        for state in ["migrating", "ready"] {
            let mut report = health(state);
            report[field] = value.clone();
            assert!(matches!(inspect(report, None).await, Status::Failed(_)));
        }
    }
}

#[tokio::test]
async fn losing_the_worktree_during_identification_never_downgrades_to_direct() {
    for git in ["ready", "missing"] {
        let mut report = health("ready");
        report["git"] = json!(git);
        let status = boot()
            .inspect(
                async { Ok(serde_json::from_value(report)?) },
                async { Ok(serde_json::from_value(machine())?) },
                ready(Ok(false)),
            )
            .await;
        assert!(matches!(status, Status::Failed(_)));
    }
}

#[tokio::test]
async fn git_only_blocks_a_healthy_machine_on_an_explicit_missing_report() {
    let mut report = health("ready");
    report["git"] = json!("missing");
    report["ok"] = json!(false);
    assert!(matches!(
        inspect(report.clone(), None).await,
        Status::Waiting(_)
    ));
    report["ok"] = json!(true);
    assert!(matches!(
        inspect(report, Some(machine())).await,
        Status::MissingGit
    ));

    for git in [None, Some("ready"), Some("unknown")] {
        let mut report = health("ready");
        if let Some(git) = git {
            report["git"] = json!(git);
        }
        let Status::Ready(machine) = inspect(report, Some(machine())).await else {
            panic!("expected the verified machine")
        };
        assert_eq!(machine.id, "local");
        assert_eq!(machine.machine_id.as_deref(), Some("instance"));
        assert!(machine.supports("bots-v1"));
    }
}

#[tokio::test]
async fn git_recovery_requires_a_local_machine_identified_by_the_same_server() {
    for (key, value) in [
        ("id", json!(" ")),
        ("id", json!("cloud:device")),
        ("machineId", Value::Null),
        ("machineId", json!("instance\n")),
        ("machineId", json!("one/two")),
        ("kind", json!("remote")),
        ("version", json!("2")),
    ] {
        let mut report = health("ready");
        report["git"] = json!("missing");
        let mut info = machine();
        info[key] = value;
        assert!(matches!(
            inspect(report, Some(info)).await,
            Status::Failed(_)
        ));
    }
}

#[tokio::test]
async fn listener_handoff_can_retry_but_denied_access_needs_attention() {
    for code in ["503", "401"] {
        let health = async { Ok(serde_json::from_value(health("ready"))?) };
        let info = async {
            Err(ServerError {
                status: code.parse().unwrap(),
                message: "private response".into(),
            }
            .into())
        };
        let status = boot()
            .inspect(health, info, async { panic!("unavailable machine") })
            .await;
        let reason = match (code, status) {
            ("503", Status::Waiting(reason)) | ("401", Status::Failed(reason)) => reason,
            _ => panic!("wrong recovery action for HTTP {code}"),
        };
        assert!(reason.contains(code) && !reason.contains("private response"));
    }
}

#[tokio::test]
async fn an_interrupted_health_request_can_be_retried_without_opening_the_machine() {
    let disconnected = io::Error::from(io::ErrorKind::ConnectionRefused);
    let result = boot()
        .inspect(
            ready(Err(disconnected.into())),
            async { panic!("unexpected /v1/info request") },
            async { panic!("unexpected confirmation") },
        )
        .await;
    assert!(matches!(result, Status::Waiting(reason) if reason.contains("refused")));
}

fn boot() -> Boot {
    serde_json::from_value(json!({
        "origin": "http://127.0.0.1:4321", "bootId": "current", "pid": 41
    }))
    .unwrap()
}

fn health(database: &str) -> Value {
    json!({
        "ok": database == "ready", "version": "1", "database": database,
        "bootId": "current", "processId": 41
    })
}

fn machine() -> Value {
    json!({
        "id": "local", "machineId": "instance", "kind": "local",
        "name": "Development", "version": "1", "platform": "linux",
        "bindHost": "0.0.0.0", "features": ["bots-v1"]
    })
}

async fn inspect(health: Value, info: Option<Value>) -> Status {
    boot()
        .inspect(
            async { Ok(serde_json::from_value(health)?) },
            async {
                Ok(serde_json::from_value(
                    info.expect("unexpected /v1/info request"),
                )?)
            },
            ready(Ok(true)),
        )
        .await
}
