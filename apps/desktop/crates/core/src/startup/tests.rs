use super::*;
use serde_json::{Value, json};

fn report() -> Value {
    json!({
        "version": 1, "stage": "openingDatabase", "state": "starting",
        "startedAt": "2026-12-05T17:31:28.000Z",
        "updatedAt": "2026-12-05T17:31:28.150Z",
        "completed": 3, "total": 7,
        "work": {"name":"private", "id":"step", "completed":3,"total":10}
    })
}

fn step(report: Value) -> Result<Option<StartupStep>> {
    let progress = serde_json::from_value::<StartupProgress>(report)?;
    progress.step("2026-12-05T17:31:29Z".parse()?)
}

#[test]
fn startup_stages_and_work_have_distinct_counts_and_fixed_labels() {
    for (stage, completed, label) in [
        ("loadingRuntime", 2, "Loading server runtime"),
        ("acquiringDatabase", 3, "Waiting for database access"),
        ("openingDatabase", 3, "Preparing database"),
        ("restoringTerminals", 4, "Restoring saved terminals"),
        ("initializingServices", 5, "Initializing server services"),
        ("checkingHealth", 6, "Checking server connection"),
        ("ready", 6, "Checking server connection"),
    ] {
        let mut input = report();
        input["stage"] = json!(stage);
        input["completed"] = json!(completed);
        if stage == "ready" {
            input["state"] = json!("ready");
        }
        let value = step(input).unwrap().unwrap();
        assert_eq!(value.label, label);
        assert_eq!((value.completed, value.total), (completed, 7));
        assert_eq!(value.work, Some((3, 10)));
        assert!(!value.failed);
    }
}

#[test]
fn unrelated_timestamps_milestones_and_invalid_work_are_rejected() {
    for (field, bad) in [
        ("updatedAt", json!("2026-12-05T18:00:00Z")),
        ("updatedAt", json!("2026-12-05T17:31:27Z")),
        ("startedAt", json!("unknown")),
        ("stage", json!("arbitrary")),
        ("completed", json!(2)),
        ("total", json!(6)),
        ("version", json!(2)),
        ("state", json!("ready")),
        ("work", json!({"completed": -1, "total": 1})),
        ("work", json!({"completed": 1, "total": 0})),
    ] {
        let mut input = report();
        input[field] = bad;
        assert!(step(input).is_err(), "{field}");
    }
    let mut stale = report();
    stale["startedAt"] = json!("2026-12-05T17:21:28Z");
    assert!(step(stale).unwrap().is_none());
}

#[test]
fn server_errors_and_private_work_labels_stay_out_of_the_display() {
    let mut input = report();
    input["state"] = json!("failed");
    input["error"] = json!("private");
    let value = step(input).unwrap().unwrap();
    assert!(value.failed);
    assert_eq!(value.label, "Preparing database");
}
