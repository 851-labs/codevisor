use super::*;
use serde_json::json;

fn relay() -> Client {
    Client::remote("http://127.0.0.1:31415", "relay".into()).unwrap()
}

fn sandbox() -> Client {
    let mut client = relay();
    client.bind_cloud_sandbox("cloud", "box").unwrap();
    client
}

fn managed() -> Value {
    json!({
        "id":"cloud","name":"Linux","kind":"remote","platform":"linux","version":"1",
        "cloudDeviceId":"cloud","bindHost":"127.0.0.1",
        "features":["canonical-chat-v1","session-event-stream-v1","transcript-pagination-v1"]
    })
}

#[test]
fn runner_upgrades_enable_full_transcript_reads_on_reconnect() {
    let client = sandbox();
    let mut info = managed();
    client
        .confirm_identity(Some("cloud"), info.clone())
        .unwrap();
    assert!(!client.supports_transcript_details());
    info["features"]
        .as_array_mut()
        .unwrap()
        .push(json!("transcript-details-v1"));
    client.confirm_identity(Some("cloud"), info).unwrap();
    assert!(client.supports_transcript_details());
}

#[test]
fn both_draft_and_foreground_connections_check_the_live_device() {
    let info = |device: Option<&str>, instance: &str| {
        json!({
            "id":"server","name":"Work","platform":"linux","version":"1",
            "cloudDeviceId":device,"machineId":instance
        })
    };
    let local = Client::new("http://127.0.0.1:31415", None).unwrap();
    assert_eq!(local.verified_server_id(), None);
    assert!(local.confirm_identity(None, info(None, "instance")).is_ok());
    assert_eq!(local.verified_server_id(), Some("server"));
    let client = relay();
    let machine = client
        .confirm_identity(Some("one"), info(Some("one"), "instance"))
        .unwrap();
    assert_eq!(client.verified_server_id(), Some("server"));
    assert!(client.matches_server("server", Some("instance"), Some("one")));
    assert!(!client.matches_server("another", Some("instance"), Some("one")));
    assert!(!client.matches_server("server", None, Some("one")));
    assert!(!client.matches_server("server", Some("instance"), None));
    assert!(!client.matches_server("server", Some("instance"), Some("two")));
    assert_eq!(client.machine_scope(&machine).as_deref(), Some("instance"));
    assert!(
        client
            .identity_for(&machine)
            .unwrap()
            .decode(info(Some("two"), "instance"))
            .is_err()
    );
    assert!(
        client
            .confirm_identity(Some("one"), info(Some("two"), "instance"))
            .is_err()
    );
    assert!(
        client
            .confirm_identity(Some("one"), info(None, "instance"))
            .is_err()
    );
    assert!(
        client
            .confirm_identity(Some("one"), info(Some("one"), ""))
            .is_err()
    );
    assert!(
        client
            .confirm_identity(Some(""), info(Some(""), "instance"))
            .is_err()
    );
    assert!(
        client
            .confirm_identity(Some("one"), info(Some("one"), "next"))
            .is_err()
    );
    assert!(
        client
            .confirm_identity(None, info(None, "instance"))
            .is_err()
    );
}

#[test]
fn a_runner_needs_a_cloud_sandbox_binding_and_matching_device_before_use() {
    let mut local = Client::new("http://127.0.0.1:31415", None).unwrap();
    assert!(local.bind_cloud_sandbox("cloud", "box").is_err());
    assert!(local.confirm_identity(None, managed()).is_err());
    assert!(relay().confirm_identity(Some("cloud"), managed()).is_err());
    let client = sandbox();
    let mut clone = client.clone();
    assert!(clone.bind_cloud_sandbox("other", "box").is_err());
    assert!(!client.is_runner());
    assert!(client.confirm_identity(Some("other"), managed()).is_err());
    assert!(!clone.is_runner());
    let machine = client.confirm_identity(Some("cloud"), managed()).unwrap();
    assert_eq!(clone.runner_device(), Some("cloud"));
    assert!(!clone.matches_server("cloud", None, Some("cloud")));
    assert!(machine.machine_id.is_none());
    assert_eq!(
        client.machine_scope(&machine).as_deref(),
        Some("runner/box")
    );
    assert!(
        client
            .identity_for(&machine)
            .unwrap()
            .decode(managed())
            .is_ok()
    );
}

#[test]
fn runner_proofs_are_rechecked_and_cannot_turn_into_an_installation() {
    let client = sandbox();
    let mut expected = client.confirm_identity(Some("cloud"), managed()).unwrap();
    let identity = client.identity_for(&expected).unwrap();
    for (field, value) in [
        ("id", json!("other")),
        ("cloudDeviceId", json!("other")),
        ("kind", json!("local")),
        (
            "features",
            json!(["canonical-chat-v1", "session-event-stream-v1"]),
        ),
        ("platform", json!("other")),
        ("machineId", Value::Null),
        ("machineId", json!("installed")),
    ] {
        let mut mismatch = managed();
        mismatch[field] = value;
        assert!(
            identity
                .decode(mismatch.clone())
                .unwrap_err()
                .is::<IdentityMismatch>()
        );
        assert!(client.confirm_identity(Some("cloud"), mismatch).is_err());
    }
    expected.machine_id = Some("installed".into());
    assert!(client.identity_for(&expected).is_none());
    assert!(client.machine_scope(&expected).is_none());
}

#[test]
fn full_cloud_sandboxes_still_require_their_original_installation_id() {
    let client = sandbox();
    let mut full = managed();
    full["machineId"] = json!("instance");
    let machine = client.confirm_identity(Some("cloud"), full).unwrap();
    assert!(!client.is_runner());
    assert_eq!(client.machine_scope(&machine).as_deref(), Some("instance"));
    assert!(client.confirm_identity(Some("cloud"), managed()).is_err());
    assert!(
        client
            .identity_for(&machine)
            .unwrap()
            .decode(managed())
            .is_err()
    );
}

#[test]
fn public_checks_never_send_a_saved_token_or_use_the_relay_route() {
    let client = Client::new("https://machine.example", Some("saved".into())).unwrap();
    let request = client.discovery_request().unwrap().build().unwrap();
    assert_eq!(
        request.url().as_str(),
        "https://machine.example/v1/discovery"
    );
    assert!(
        !request
            .headers()
            .contains_key(reqwest::header::AUTHORIZATION)
    );
    assert!(relay().discovery_request().is_err());
}

#[test]
fn a_local_readiness_check_freezes_both_identifiers_before_a_file_write() {
    let client = Client::new("http://127.0.0.1:31415", None).unwrap();
    let machine = |id: &str, instance: &str| {
        serde_json::from_value::<Machine>(json!({
            "id": id, "machineId": instance, "platform":"linux", "version":"1","name":"Test"
        }))
        .unwrap()
    };
    let first = machine("server", "first");
    assert!(relay().bind_local(&first).is_err());
    assert!(
        Client::new("https://machine.example", None)
            .unwrap()
            .bind_local(&first)
            .is_err()
    );
    assert!(client.bind_local(&first).is_ok());
    assert!(client.bind_local(&first).is_ok());
    let proof = client.0.verified.get().unwrap();
    let report = |server: &str, instance: &str| {
        let discovery: Discovery =
            serde_json::from_value(json!({"serverId":server,"machineId":instance})).unwrap();
        discovery.verify(proof)
    };
    assert!(report("server", "first").is_ok());
    for (server, instance) in [
        ("new", "first"),
        ("server", "second"),
        ("server", ""),
        ("server", "first "),
    ] {
        assert!(client.bind_local(&machine(server, instance)).is_err());
        assert!(report(server, instance).is_err());
    }
    assert!(report("server", "first").is_ok());
}

#[tokio::test]
async fn an_unidentified_connection_cannot_verify_a_write() {
    let client = Client::new("http://127.0.0.1:31415", None).unwrap();
    for candidate in [client, relay(), sandbox()] {
        let result = candidate.verify_connection().await.unwrap_err();
        assert!(result.is::<IdentityMismatch>());
    }
}
