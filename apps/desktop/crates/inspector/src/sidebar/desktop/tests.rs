use super::{Client, DesktopAction, Machine, Phase, SHARING, Target, status::Status};
use serde_json::{Value, from_value, json};

fn machine(platform: &str) -> Machine {
    from_value(json!({
        "id": "server",
        "machineId": "instance",
        "name": "Workspace host",
        "platform": platform,
        "version": "1"
    }))
    .unwrap()
}

fn remote() -> Client {
    Client::new("https://example.invalid", None).unwrap()
}

#[test]
fn desktop_requires_a_remote_host_and_matches_both_ids_and_the_exact_connection() {
    let local = Client::new("http://127.0.0.1:9101", None).unwrap();
    let client = remote();
    let mut host = machine("linux");
    host.features.push(super::SETUP.into());
    assert!(Target::new(&local, &host).is_none());
    let target = Target::new(&client, &host).unwrap();
    assert!(target.matches(&client, &host));
    assert!(!target.matches(&remote(), &host));
    let event = target.event(DesktopAction::Setup);
    assert_eq!(event.machine_id, "server");
    assert_eq!(event.instance_id, "instance");
    assert_eq!(event.connection, client.connection_id());
    host.id = "other".into();
    assert!(!target.matches(&client, &host));
    host.id = "server".into();
    host.machine_id = Some("new".into());
    assert!(!target.matches(&client, &host));
    host.machine_id = None;
    assert!(Target::new(&client, &host).is_none());
}

#[test]
fn only_linux_offers_setup_without_a_sharing_feature() {
    let client = remote();
    for platform in ["darwin", "win32"] {
        let mut host = machine(platform);
        assert!(Target::new(&client, &host).is_none());
        host.features.push(SHARING.into());
        assert!(Target::new(&client, &host).is_some());
    }
    let mut host = machine("linux");
    assert!(Target::new(&client, &host).is_none());
    host.features.push(super::SETUP.into());
    assert!(Target::new(&client, &host).is_some());
}

fn phase(value: Value, shared: bool) -> Phase {
    from_value::<Status>(value).unwrap().phase(shared)
}

#[test]
fn setup_actions_require_an_idle_desktop_and_open_requires_live_sharing() {
    for (value, expected, setup) in [
        (json!({"state":"none"}), Phase::Missing, true),
        (json!({"state":"outdated"}), Phase::Outdated, true),
        (json!({"state":"stopped"}), Phase::Stopped, true),
        (
            json!({"state":"none","missing":["xfce"],"packageManager":"apt","sudo":"password"}),
            Phase::Administrator,
            true,
        ),
        (
            json!({"state":"none","unitOwnedByAnother":true}),
            Phase::ManagedElsewhere,
            false,
        ),
        (
            json!({"state":"running","busy":"installing"}),
            Phase::Installing,
            false,
        ),
    ] {
        let status = phase(value, true);
        assert_eq!(status, expected);
        assert_eq!(status.permits(DesktopAction::Setup), setup);
        assert!(!status.permits(DesktopAction::Open));
    }
    let shared = phase(json!({"state":"running","unitOwnedByAnother":true}), true);
    assert!(shared.permits(DesktopAction::Open));
    assert!(!shared.permits(DesktopAction::Setup));
}

#[test]
fn delayed_sharing_has_a_bounded_wait_and_can_recover() {
    let running = json!({"state":"running"});
    let waiting = phase(running.clone(), false);
    let mut state = waiting;
    for _ in 0..10 {
        assert!(!state.permits(DesktopAction::Open));
        assert_ne!(state, Phase::NotShared);
        state = state.transition(waiting);
    }
    assert_eq!(state, Phase::NotShared);
    assert_eq!(state.transition(waiting), Phase::NotShared);
    assert!(
        state
            .transition(phase(running, true))
            .permits(DesktopAction::Open)
    );
}
