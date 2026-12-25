use super::*;
use actions::Job;
use api::{Health, Server};
use harness::Harness;
use serde::de::DeserializeOwned;
use status::{Drain, Phase, Run};

pub(super) fn decode<T: DeserializeOwned>(value: Value) -> T {
    serde_json::from_value(value).unwrap()
}

fn run(step: &str) -> Run {
    decode(json!({
        "state": step, "pausing": 2, "startedAt": "run-1",
        "harnessIds": ["codex", "other"], "currentHarnessId": "other"
    }))
}

pub(super) fn server() -> Server {
    decode(json!({
        "currentVersion":"1.0", "currentBuildNumber":12,
        "latestVersion":"1.0-alpha.13", "latestBuildNumber":13,
        "channel":"alpha", "updateAvailable":true
    }))
}

pub(super) fn harness_item(id: &str, notes: Option<&str>) -> Component {
    decode::<Harness>(json!({
        "id":id,"name":id,
        "updateInfo":{"installedVersion":"1","latestVersion":"2","updateAvailable":true,"notes":notes}
    })).component(None).unwrap()
}

pub(super) fn machine() -> (UpdateRoutes, Machine) {
    let client = Client::new("http://127.0.0.1:0", None).unwrap();
    let routes = UpdateRoutes::default();
    routes.replace(vec![("source".into(), client.clone())]);
    let peer = routes.scope(&client).unwrap().source;
    let host = Host {
        name: "Source".into(),
        source: peer.clone(),
        peer,
        sandbox: None,
    };
    let state = State {
        run: Some(run("idle")),
        ..State::default()
    };
    (routes, Machine { host, state })
}

#[test]
fn sidebar_count_and_settings_count_agree_even_during_a_run() {
    let (_routes, mut host) = machine();
    assert_eq!(host.state.summary().label(), None);
    host.state.harnesses.push(harness_item("codex", None));
    assert_eq!(
        host.state.summary().label().as_deref(),
        Some("1 update available")
    );
    server().apply(&mut host.state, None);
    assert_eq!(
        host.state.summary().label().as_deref(),
        Some("2 updates available")
    );
    let mut pane = Updates::group(vec![host], vec![]);
    assert_eq!(pane.update_count(), Some(2));
    pane.machines[0].state.run = Some(run("updating"));
    assert_eq!(
        pane.machines[0].state.summary().label().as_deref(),
        Some("Updating…")
    );
    assert!(pane.in_progress());
    assert_eq!(pane.update_count(), Some(2));
}

#[test]
fn direct_network_and_disconnected_clients_have_distinct_recovery_paths() {
    let direct = Client::new("https://unverified.invalid", None).unwrap();
    let relay = Client::remote("http://127.0.0.1:0", "fixture".into()).unwrap();
    let routes = UpdateRoutes::default();
    routes.replace(vec![
        ("direct".into(), direct.clone()),
        ("relay".into(), relay.clone()),
    ]);
    let issue = routes.scope(&direct).err().unwrap();
    assert!(!routes.can_review_harness(&direct));
    assert!(routes.can_review_harness(&relay));
    assert_eq!(issue, AccessIssue::Direct);
    assert_eq!(issue.update_count(), Some(0));
    assert!(!issue.in_progress());
    for signed_in in [false, true] {
        let (title, path) = issue.guidance(signed_in);
        assert!(title.contains("direct network connection"));
        assert!(path.contains("local server"));
        assert!(path.contains("Connect under Machines"));
        assert_eq!(path.contains("sign in"), !signed_in);
    }
    assert_eq!(routes.scope(&relay).unwrap().peers.len(), 1);
    routes.replace(vec![]);
    assert_eq!(routes.scope(&relay).err(), Some(AccessIssue::Disconnected));
    assert!(!routes.can_review_harness(&relay));
}

#[test]
fn a_confirmation_never_follows_a_replacement_at_the_same_address() {
    let (routes, machine) = machine();
    let old = machine.host.client().unwrap();
    let loader = routes.clone();
    let replacement = Client::new(old.base_url(), None).unwrap();
    assert!(!routes.replace(vec![("source".into(), old.clone())]));
    assert_eq!(
        machine.host.client().unwrap().connection_id(),
        old.connection_id()
    );
    routes.replace(vec![("source".into(), replacement.clone())]);
    assert!(machine.host.client().is_err());
    assert!(loader.scope(&old).is_err());
    assert!(!loader.can_review_harness(&old));
    assert!(loader.can_review_harness(&replacement));
    assert!(routes.scope(&replacement).is_ok());
    routes.replace(vec![("source".into(), old)]);
    assert!(machine.host.client().is_err());
}

#[test]
fn approvals_reject_ambiguous_connections_and_pin_the_verified_server_instance() {
    let (routes, machine) = machine();
    let client = machine.host.client().unwrap();
    let peer = &machine.host.peer;
    let info =
        |id: &str, instance: &str| decode(json!({"id":id,"machineId":instance,"name":"Source"}));
    assert!(!peer.identifies(&info("other", "different")));
    assert!(!peer.identifies(&info("source", "")));
    assert!(peer.identifies(&info("source", "original")));
    assert!(!peer.identifies(&info("source", "replacement")));

    let different = Client::new("http://localhost:0", None).unwrap();
    let same_origin = Client::new(client.base_url(), None).unwrap();
    for (id, other) in [
        ("SOURCE", different),
        ("other", client.clone()),
        ("other", same_origin),
    ] {
        routes.replace(vec![("source".into(), client.clone()), (id.into(), other)]);
        assert!(routes.scope(&client).is_err());
    }
}

#[test]
fn only_a_temporarily_unavailable_server_gets_a_boot_health_probe() {
    use reqwest::StatusCode;
    for (status, expected) in [
        (StatusCode::SERVICE_UNAVAILABLE, true),
        (StatusCode::UNAUTHORIZED, false),
        (StatusCode::FORBIDDEN, false),
        (StatusCode::NOT_FOUND, false),
    ] {
        let error = desktop_core::ServerError {
            status,
            message: String::new(),
        };
        assert_eq!(routes::booting(&error.into()), expected);
    }
    assert!(!routes::booting(&anyhow::anyhow!("Machine changed")));
}

#[test]
fn development_builds_report_installed_versions_without_offering_server_updates() {
    for update in [false, true] {
        let (_routes, mut machine) = machine();
        decode::<Server>(json!({
            "currentVersion":"0.1.0", "latestVersion":"0.1.0", "updateAvailable":update,
            "channel":"development", "migrationState":"idle"
        }))
        .apply(&mut machine.state, None);
        let component = machine.state.server.as_ref().unwrap();
        assert_eq!(
            component.version.installed_version.as_deref(),
            Some("0.1.0")
        );
        assert!(!component.available());
        assert!(Job::all(&machine).is_none());
        machine.state.harnesses.push(harness_item("codex", None));
        let call = Job::all(&machine).unwrap().request(&machine.state).unwrap();
        assert!(matches!(call, Call::Post(path, _) if path == "/v1/harnesses/codex/update"));
    }
}

#[test]
fn server_updates_require_an_explicitly_independent_ready_host() {
    for (ownership, managed, expected) in [
        (Some(false), false, true),
        (Some(true), false, false),
        (None, false, false),
        (Some(false), true, false),
    ] {
        let health: Health = decode(json!({
            "ok":true,"database":"ready","appOwned":ownership,"serviceManaged":managed
        }));
        assert_eq!(health.standalone(), expected);
    }
    let migrating: Health = decode(json!({
        "ok":false,"database":"migrating","appOwned":false,
        "migration":{"name":"Updating data","completed":1,"total":4}
    }));
    assert!(!migrating.standalone());
    assert_eq!(
        migrating.migration(),
        Some(Phase::Working("Updating data".into(), Some(25.)))
    );
}

#[test]
fn the_last_check_includes_up_to_date_harnesses_and_ignores_uninstalled_ones() {
    let mut state = State::default();
    let row = |id: &str, installed: bool, checked: &str| {
        decode(json!({
            "id":id, "name":id, "settings":{"global":{"installed":installed}},
            "updateInfo":{"updateAvailable":false, "checkedAt":checked}
        }))
    };
    state.apply_harnesses(vec![
        row("one", true, "2026-03-01T23:01:00Z"),
        row("two", false, "2026-03-01T23:02:00Z"),
        row("three", true, "2026-03-01T21:00:00Z"),
    ]);
    assert_eq!(state.checked_at.as_deref(), Some("2026-03-01T23:01:00Z"));
    assert!(state.harnesses.is_empty());
}

#[test]
fn update_all_skips_major_releases_and_rechecks_the_selected_versions() {
    let (_routes, mut machine) = machine();
    machine
        .state
        .harnesses
        .push(harness_item("major", Some("Review this change")));
    assert!(Job::all(&machine).is_none());
    machine.state.harnesses.push(harness_item("one", None));
    server().apply(&mut machine.state, None);
    let job = Job::all(&machine).unwrap();
    let Some(Call::Post(path, body)) = job.request(&machine.state) else {
        panic!("Expected an update run")
    };
    assert_eq!(path, "/v1/updates/run");
    assert_eq!(body, json!({"harnessIds":["one"],"serverChannel":"alpha"}));
    machine.state.harnesses[1].version.notes = Some("New warning".into());
    assert!(job.request(&machine.state).is_none());
    machine.state.harnesses[1].version.notes = None;
    machine.state.harnesses[1].version.latest_version = Some("3".into());
    assert!(job.request(&machine.state).is_none());
    machine.state.harnesses[1].version.latest_version = Some("2".into());
    machine.state.server = None;
    assert!(job.request(&machine.state).is_none());
}

#[test]
fn harness_only_runs_cannot_request_a_server_restart_or_join_a_busy_machine() {
    let (_routes, mut machine) = machine();
    machine.state.harnesses = vec![harness_item("one", None), harness_item("two", None)];
    let job = Job::all(&machine).unwrap();
    let Some(Call::Post(_, body)) = job.request(&machine.state) else {
        panic!("Expected a harness run")
    };
    assert_eq!(body, json!({"harnessIds":["one","two"]}));
    machine.state.run = Some(run("pausing"));
    assert!(job.request(&machine.state).is_none());
    machine.state.run = None;
    assert!(job.request(&machine.state).is_none());
}

#[test]
fn only_the_original_harness_scoped_pause_is_cancellable() {
    let drain: Drain = decode(json!({
        "state":"draining","startedAt":"drain-1","harnessIds":["codex","other"]
    }));
    let pausing = run("pausing");
    let original = pausing.pause(&drain).unwrap();
    assert!(original.includes("codex"));
    assert!(!original.includes("unrelated"));
    for phase in ["idle", "updating", "continuing", "holding", "restarting"] {
        assert!(run(phase).pause(&drain).is_none());
    }
    for scope in [json!(null), json!([]), json!(["other"])] {
        let other = decode(json!({"state":"draining","startedAt":"drain-1","harnessIds":scope}));
        assert!(pausing.pause(&other).is_none());
    }
    let mut replacement = run("pausing");
    replacement.started_at = "run-2".into();
    assert_ne!(replacement.pause(&drain), Some(original));
    let mut malformed = run("pausing");
    malformed.harness_ids = vec![String::new()];
    let empty_id = decode(json!({"state":"draining","startedAt":"drain-1","harnessIds":[""]}));
    assert!(malformed.pause(&empty_id).is_none());
}

#[test]
fn lifecycle_progress_and_errors_survive_missing_version_metadata() {
    let lifecycle = |phase: &str| {
        decode::<Harness>(json!({
            "id":"codex","name":"Codex","lifecycle":{"phase":phase,"targetVersion":"2"}
        }))
    };
    for (step, expected) in [
        ("idle", "Updating to 2…"),
        ("pausing", "Pausing 2 chats…"),
        ("updating", "Waiting to update…"),
        ("continuing", "Continuing chats…"),
    ] {
        let item = lifecycle("updating").component(Some(&run(step))).unwrap();
        assert_eq!(item.phase.detail(String::new()), expected);
    }
    let failure: Harness = decode(json!({
        "id":"codex", "name":"Codex",
        "updateInfo":{"updateAvailable":true},
        "lifecycle":{"phase":"failed","failedPhase":"updating","error":"Disk full\nAuthorization: Bearer fixture\nTry a different drive"}
    }));
    let item = failure.component(None).unwrap();
    assert_eq!(item.phase.detail(String::new()), "Update failed: Disk full");
    assert_eq!(
        item.phase.failure(),
        Some("Disk full\n[Sensitive output omitted]\nTry a different drive")
    );
    assert!(item.available());
    let hidden = Phase::failed(Some("token=fixture\nDisk full"), "Failed.");
    assert_eq!(hidden.detail(String::new()), "Update failed: Disk full");
}
