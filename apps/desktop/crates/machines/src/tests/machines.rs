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
        "https://test.invalid/v1/..",
        "https://@test.invalid",
        "https:///test.invalid",
        "http:test.invalid",
    ] {
        assert!(Direct::new(bad, "").is_err());
    }
    assert!(Direct::new("https://example.org", "token\nanother").is_err());
}

#[test]
fn local_network_policy_cannot_be_applied_to_a_peer_or_a_loopback_relay() {
    use crate::api::Api;
    use desktop_core::Client;
    let local = Client::new("http://127.0.0.1:10001", None).unwrap();
    let peer = Client::new("https://server.invalid", None).unwrap();
    let relay = Client::remote("http://127.0.0.1:10002", "mock".into()).unwrap();
    assert!(Api::new(local).local.is_some());
    assert!(Api::new(peer).local.is_none());
    assert!(Api::new(relay).local.is_none());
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

#[test]
fn join_only_accepts_a_machine_invite_with_a_reviewable_cloud_origin() {
    use crate::{editor::Editor, fields::Value, operation::Operation};

    let mut editor = Editor::join();
    let token = "x".repeat(20);
    for invalid in [
        "not-an-invite".to_owned(),
        format!("cvi1.aHR0cHM6Ly9hQGI.{token}"),
        format!("cvi1.ZmlsZTovLy8.{token}"),
        format!("cvi1.!!!!.{token}"),
        "cvi1.aHR0cHM6Ly9leGFtcGxlLmludmFsaWQ.short".into(),
        format!("cvi1.aHR0cHM6Ly9leGFtcGxlLmludmFsaWQ.{token}.extra"),
    ] {
        editor.draft.insert("invite".into(), Value::Text(invalid));
        assert!(editor.operation().is_err());
    }
    let code = format!("cvi1.aHR0cHM6Ly9leGFtcGxlLmludmFsaWQ.{token}");
    editor
        .draft
        .insert("invite".into(), Value::Text(format!(" {code}\n")));
    let Ok(Operation::Join { code, .. }) = editor.operation() else {
        panic!("expected a join")
    };
    assert_eq!(code.origin, "https://example.invalid");
}

#[test]
fn ssh_diagnostics_explain_failures_without_echoing_remote_output() {
    for (status, reason, hint) in [
        (
            502,
            "REMOTE HOST IDENTIFICATION HAS CHANGED!",
            "fingerprint",
        ),
        (502, "Permission denied (publickey)", "username"),
        (502, "Could not resolve hostname", "alias"),
        (502, "connection refused", "firewall"),
        (502, "codevisor: this host needs curl", "curl"),
        (
            409,
            "already connected to a Codevisor account",
            "already linked",
        ),
        (504, "didn't appear", "was installed"),
    ] {
        let error = ServerError {
            status: reqwest::StatusCode::from_u16(status).unwrap(),
            message: format!("{reason}\nprivate-output"),
        };
        let visible = crate::enrollment::enrollment_failure(&error.into());
        assert!(visible.contains(hint), "{visible}");
        assert!(!visible.contains("private-output"));
    }
}

#[test]
fn a_changed_key_blocks_remote_navigation_until_account_review() {
    use crate::{MachineRequest, RemoteAccess, RemoteDestination};
    let mut access = RemoteAccess::default();
    let destination = RemoteDestination::Workspace {
        sandbox_id: "box".into(),
        workspace_id: "work".into(),
    };
    access.changed_keys.insert("peer".into());
    assert_eq!(
        access.request("peer", destination.clone()),
        MachineRequest::ReviewKey {
            device_id: "peer".into()
        }
    );
    access.changed_keys.clear();
    assert_eq!(
        access.request("peer", destination.clone()),
        MachineRequest::OpenRemote {
            device_id: "peer".into(),
            destination
        }
    );
}

#[test]
fn a_pin_change_on_the_current_relay_stops_setup_even_without_a_cloud_roster() {
    let mut access = crate::RemoteAccess::default();
    access.changed_keys.insert("device".into());
    let info = serde_json::from_value(json!({
        "id":"server", "cloudDeviceId":"device", "name":"Lab", "platform":"linux", "version":"0"
    }))
    .unwrap();
    let address = "http://127.0.0.1:10001";
    let local = desktop_core::Client::new(address, None).unwrap();
    let relayed = desktop_core::Client::remote(address, "mock".into()).unwrap();
    assert_eq!(access.changed_server(&local, &info), None);
    assert_eq!(access.changed_server(&relayed, &info), Some("device"));
    access.changed_keys.clear();
    access.changed_keys.insert("other".into());
    assert_eq!(access.changed_server(&relayed, &info), None);
}

#[test]
fn invitations_stop_being_copyable_at_the_exact_expiration() {
    let invite: crate::invite::Invite = serde_json::from_value(json!({
        "code":format!("cvi1.aHR0cHM6Ly9leGFtcGxlLmludmFsaWQ.{}", "x".repeat(20)),
        "expiresAt":"2026-01-01T00:10:00Z"
    }))
    .unwrap();
    let expires = invite.expires_at;
    let instant = chrono::Duration::milliseconds(1);
    assert_eq!(invite.remaining(expires - instant), Some(1));
    assert_eq!(invite.remaining(expires), None);
    assert_eq!(invite.remaining(expires + instant), None);
}

#[test]
fn the_server_can_issue_a_lan_invite_for_a_self_hosted_cloud() {
    let token = "a".repeat(20);
    let invite = serde_json::from_value::<crate::invite::Invite>(json!({
        "code":format!("cvi1.aHR0cDovL2V4YW1wbGUuaW52YWxpZA.{token}"),
        "expiresAt":"2026-01-01T00:10:00Z"
    }))
    .expect("valid HTTP invite from the Cloud client");
    assert_eq!(invite.code.origin, "http://example.invalid");
    assert!(invite.code.warning().is_some());
    assert!(crate::CloudSession::new(&invite.code.origin, "mock").is_err());
}

#[test]
fn enrollment_survives_a_new_server_id_and_joins_roles_by_cloud_device_id() {
    use crate::api::Data;
    let mut data = Data {
        info: Some(serde_json::from_value(json!({"id":"home","name":"Home","platform":"linux","version":"0","cloudDeviceId":"my-device"})).unwrap()),
        presence: serde_json::from_value(json!({"machines":[
            {"name":"Home","deviceId":"my-device","serverId":"home","online":true},
            {"name":"Build","deviceId":"peer","serverId":"new-server","online":true},
            {"name":"Temporary","deviceId":"other","serverId":"temp","online":true,"ephemeral":{"provider":"tart","ownerDeviceId":"my-device"}}
        ]})).unwrap(),
        roles: Some(serde_json::from_value(json!({
            "machineId":"my-device","roles":[
                {"role":"sync","held":false,"version":2,"holder":"peer"},
                {"role":"tools","held":true,"version":1,"holder":"my-device"}
            ],
            "cloud":[{"role":"sync","version":2,"holder":"peer","candidates":[]}]
        })).unwrap()),
        ..Data::default()
    };
    let info = data.info.as_ref().unwrap();
    data.machines.push(info.current());
    data.presence.merge(&mut data.machines, info);
    let peer = data.enrolled("cloud:peer").unwrap();
    assert_eq!(peer.id, "new-server");
    assert!(data.needs_update(peer));
    assert!(data.enrolled("home").is_none());
    assert!(data.machine("temp").is_none());
    assert_eq!(data.held_roles("new-server"), ["sync"]);
    assert_eq!(data.held_roles("home"), ["tools"]);
    data.presence.machines[1].server_id = Some("cloud:my-device".into());
    assert!(data.presence.validate().is_err());
}

#[test]
fn local_network_rejects_unknown_tunnel_policy_instead_of_assuming_success() {
    use crate::machine::PathPolicy;
    for unknown in [
        json!(""),
        json!("unknown"),
        json!("direct"),
        json!(null),
        json!("pending"),
    ] {
        assert!(serde_json::from_value::<PathPolicy>(json!({"pathPolicy":unknown})).is_err());
    }
}

#[test]
fn local_network_requires_the_server_to_honor_the_requested_policy() {
    use crate::machine::PathPolicy;
    for (policy, allowed) in [("auto", true), ("direct-only", true), ("relay-only", false)] {
        let reply: PathPolicy = serde_json::from_value(json!({"pathPolicy":policy})).unwrap();
        assert!(reply.accepts(allowed));
        assert!(!reply.accepts(!allowed));
    }
    let no_tunnel: PathPolicy = serde_json::from_value(json!({})).unwrap();
    assert!(no_tunnel.accepts(false));
    assert!(no_tunnel.accepts(true));
}
