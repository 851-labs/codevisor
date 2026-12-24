use super::*;
use crate::updates::tests::{decode, machine};
use actions::Job;

fn route() -> Route {
    Route {
        access: Access::default(),
        target: Target {
            sandbox: "box".into(),
            device: "source".into(),
        },
    }
}

fn info(current: &str, latest: &str, report: Value) -> Info {
    decode(json!({
        "channel":"alpha", "currentVersion":current, "latestVersion":latest,
        "updateAvailable":current != latest, "migrationState":"idle",
        "checkedAt":"2026-01-01T00:00:00Z", "lastApply":report
    }))
}

#[test]
fn a_runner_job_never_builds_a_server_call_or_reuses_a_changed_review() {
    let (_routes, mut machine) = machine();
    let route = route();
    assert!(Target::bound(&machine.host.peer).is_none());
    machine.state = info("1", "2", Value::Null).state(route.clone(), "1", None);
    let job = Job::all(&machine).unwrap();
    assert!(job.request(&machine.state).is_none());
    let selected = machine.state.server.as_ref().unwrap();
    let changed = info("1", "3", Value::Null).state(route.clone(), "1", None);
    assert!(!changed.server.unwrap().matches_review(selected));
    let mismatch = info("1", "2", Value::Null).state(route.clone(), "0", None);
    assert!(!mismatch.can_install());
    let draining = info("1", "2", json!({"state":"draining","at":"now"})).state(route, "1", None);
    assert!(draining.in_progress());
    assert!(!draining.can_install());
}

#[test]
fn a_restart_needs_the_live_target_and_cloud_confirmation_and_ignores_old_failures() {
    let (_routes, machine) = machine();
    let pending = Attempt {
        host: machine.host,
        version: "2".into(),
        channel: Channel::Alpha,
        previous: Some("before".into()),
        started: Instant::now(),
    };
    let failed = |at| {
        info(
            "1",
            "2",
            json!({"state":"failed","at":at,"message":"Runner busy"}),
        )
    };
    assert!(failed("before").phase("1", Some(&pending)).active());
    assert_eq!(
        failed("after").phase("1", Some(&pending)).failure(),
        Some("Runner busy")
    );
    assert!(
        info("1", "2", Value::Null)
            .phase("2", Some(&pending))
            .active()
    );
    assert!(
        info("2", "2", Value::Null)
            .phase("1", Some(&pending))
            .active()
    );
    assert_eq!(
        info("2", "3", Value::Null).phase("2", Some(&pending)),
        Phase::Idle
    );
}

#[test]
fn replacing_or_removing_the_account_revokes_every_outstanding_route() {
    let session = |token| CloudSession::new("https://cloud.example.test", token).unwrap();
    let mut access = Access::default();
    access.replace(Some(session("first")));
    let first = access.clone();
    assert!(first.session().is_some());
    access.replace(Some(session("second")));
    assert!(!first.same(&access));
    assert!(first.session().is_none());
    let second = access.clone();
    access.replace(None);
    assert!(second.session().is_none());
    access.replace(Some(session("first")));
    assert!(first.session().is_none());
}
