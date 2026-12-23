use crate::{
    MachineEvent,
    api::path_id,
    machine::{Added, Enrollment, Machine, Roles},
    operation::{Direct, failure},
};
use desktop_core::ServerError;
use serde_json::json;

#[test]
fn direct_connection_separates_credentials_and_classifies_unencrypted_networks() {
    let direct = Direct::new("  https://example.org:443/  ", " secret-test-value ").unwrap();
    assert_eq!(direct.origin, "https://example.org");
    assert_eq!(direct.token.as_deref(), Some("secret-test-value"));
    assert!(!direct.unencrypted());
    let event = MachineEvent::Connect(direct.origin, direct.token);
    assert!(!format!("{event:?}").contains("secret-test-value"));

    let local = Direct::new("http://[::1]:8022/", "   ").unwrap();
    assert_eq!(local.origin, "http://[::1]:8022");
    assert!(local.token.is_none());
    assert!(!local.unencrypted());
    assert!(
        Direct::new("http://localhost.example.org", "t")
            .unwrap()
            .unencrypted()
    );

    for bad in [
        "not a URL",
        "ssh://test.invalid",
        "https://u:p@test.invalid",
        "https://test.invalid/?token=credential",
        "https://test.invalid/#token",
        "https://test.invalid/v1",
    ] {
        assert!(Direct::new(bad, "").is_err());
    }
    assert!(Direct::new("https://example.org", "token\nanother").is_err());
}

#[test]
fn only_persistent_peers_can_be_disconnected() {
    let mut machine: Machine = serde_json::from_value(json!({
        "id":"cloud:device-a","name":"Lab","isCurrent":false,"online":false,"lastSeen":"2026-03-23T09:01:00Z"
    })).unwrap();
    let now = "2026-03-23T09:06:59Z".parse().unwrap();
    assert!(machine.can_disconnect());
    assert_eq!(machine.status(false, now), "Last seen 5 minutes ago");
    machine.is_current = true;
    assert!(!machine.can_disconnect());
    machine.is_current = false;
    machine.ephemeral = Some(
        serde_json::from_value(json!({"provider":"daytona","ownerDeviceId":"owner"})).unwrap(),
    );
    assert!(!machine.can_disconnect());
}

#[test]
fn roles_resolve_device_ids_and_preserve_unassigned_and_local_status() {
    let roles: Roles = serde_json::from_value(json!({
        "machineId":"here",
        "roles":[{"role":"sandbox-manager","version":4,"holder":"other","held":false}],
        "cloud":[{"role":"sandbox-manager","version":4,"holder":"other","candidates":[
            {"deviceId":"other","name":"Mac Studio","availability":"always-on","recentDrops":0,"rank":1,"online":true}
        ]}]
    })).unwrap();
    assert_eq!(roles.holder(roles.roles[0].holder.as_deref()), "Mac Studio");
    assert_eq!(roles.holder(Some("here")), "This machine");
    assert_eq!(roles.holder(None), "Unassigned");
}

#[test]
fn ssh_defaults_are_omitted_and_setup_uses_the_server_contract() {
    let minimal = Enrollment::new("  build  ", "  ", "", false).unwrap();
    assert_eq!(
        serde_json::to_value(&minimal).unwrap(),
        json!({"ssh":"build"})
    );
    let configured = Enrollment::new("dev@build", "  CI  ", "2200", true).unwrap();
    assert_eq!(
        serde_json::to_value(&configured).unwrap(),
        json!({
            "ssh":"dev@build","name":"CI","sshPort":2200,"desktop":true
        })
    );
    assert!(configured.timeout() > minimal.timeout());
    let added: Added = serde_json::from_value(json!({
        "machine":{"id":"build","name":"CI","online":true,"isCurrent":false},"desktop":"not-set-up"
    }))
    .unwrap();
    assert!(added.message().contains("Added CI"));
    assert!(added.message().contains("wasn’t set up"));
}

#[test]
fn invalid_ssh_requests_are_rejected_before_an_invite_can_be_created() {
    for destination in [
        "",
        " ",
        "-oProxyCommand=x",
        "user@a b",
        "user:password@host",
        "ssh://host",
        "@host",
        "user@",
    ] {
        assert!(Enrollment::new(destination, "", "", false).is_err());
    }
    for port in ["0", "65536", "1.5", "-1", "abc"] {
        assert!(Enrollment::new("build", "", port, false).is_err());
    }
    assert!(Enrollment::new("build", &"🚀".repeat(61), "22", false).is_err());
    assert!(Enrollment::new("build", &"🚀".repeat(60), "65535", false).is_ok());
}

#[test]
fn resource_identifiers_cannot_traverse_the_api_path() {
    for id in ["", ".", ".."] {
        assert!(path_id(id).is_err());
    }
    assert_eq!(
        path_id("cloud:a/b?cascade=true").unwrap(),
        "cloud%3Aa%2Fb%3Fcascade%3Dtrue"
    );
}

#[test]
fn errors_cannot_echo_tokens_or_setup_output() {
    let error = ServerError {
        status: reqwest::StatusCode::BAD_GATEWAY,
        message: "installation failed: CODEVISOR_INVITE=never-display".into(),
    };
    let visible = failure(&error.into(), "Couldn’t install.");
    assert!(visible.contains("502"));
    assert!(!visible.contains("never-display"));
}
