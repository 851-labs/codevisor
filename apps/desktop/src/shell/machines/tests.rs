use super::*;

#[test]
fn explicit_loopback_connections_can_manage_only_their_own_machine() {
    let local = Client::new("http://127.0.0.1:3333", None).unwrap();
    let other = Client::new("http://127.0.0.1:4444", None).unwrap();
    let remote = Client::remote("http://127.0.0.1:5555", "test".into()).unwrap();
    let routes = Routes {
        peers: vec![
            ("dev".into(), local.clone()),
            ("approved".into(), remote.clone()),
        ],
        ..Default::default()
    };
    assert_eq!(routes.settings_peers("approved", &remote).len(), 2);
    assert!(routes.settings_peers("other", &remote).is_empty());
    let peers = routes.settings_peers("dev", &other);
    assert_eq!(peers.len(), 1);
    assert_eq!(peers[0].1.connection_id(), other.connection_id());
    let direct = Client::new("https://example.test", None).unwrap();
    assert!(routes.settings_peers("approved", &direct).is_empty());
}

#[test]
fn a_guest_resource_requires_two_distinct_unambiguous_approved_connections() {
    let host = Client::new("http://127.0.0.1:3333", None).unwrap();
    let other = Client::new("http://127.0.0.1:4444", None).unwrap();
    let replaced = Client::new("http://127.0.0.1:3333", None).unwrap();
    let mut routes = Routes::default();
    assert!(routes.resource_client("dev", &host, Some("peer")).is_none());
    assert_eq!(
        routes
            .resource_client("dev", &host, None)
            .unwrap()
            .connection_id(),
        host.connection_id()
    );
    routes.peers.push(("peer".into(), other.clone()));
    assert!(routes.resource_client("dev", &host, Some("peer")).is_none());
    routes.peers.push(("dev".into(), host.clone()));
    assert!(
        routes
            .resource_client("dev", &replaced, Some("peer"))
            .is_none()
    );
    assert_eq!(
        routes
            .resource_client("dev", &host, Some("peer"))
            .unwrap()
            .connection_id(),
        other.connection_id()
    );
    routes.peers.push(("PEER".into(), replaced));
    assert!(routes.resource_client("dev", &host, Some("peer")).is_none());
    assert!(routes.resource_client("dev", &host, Some("PEER")).is_none());
    routes.peers.push(("alias".into(), host.clone()));
    assert!(
        routes
            .resource_client("dev", &host, Some("alias"))
            .is_none()
    );
}

#[test]
fn unrelated_disconnect_or_registration_does_not_consume_a_destination() {
    let mut machines = Machines {
        opening: Some(Opening {
            device: "new".into(),
            target: OpenTarget::Show(RemoteDestination::Workspace {
                sandbox_id: "sandbox".into(),
                workspace_id: "w".into(),
            }),
        }),
        ..Default::default()
    };
    assert!(machines.take("other").is_none());
    let open = machines.take("new").unwrap();
    let OpenTarget::Show(destination) = open.target else {
        panic!("missing destination")
    };
    assert_eq!(sandbox_id(&destination), Some("sandbox"));
    assert!(machines.take("new").is_none());
}

#[test]
fn ordinary_devices_and_ephemeral_desktops_have_separate_destinations() {
    assert!(sandbox_id(&RemoteDestination::Desktop).is_none());
    assert!(sandbox_id(&RemoteDestination::Machine).is_none());
    assert_eq!(
        sandbox_id(&RemoteDestination::SandboxDesktop {
            sandbox_id: "box".into()
        }),
        Some("box")
    );
    assert_eq!(
        sandbox_id(&RemoteDestination::Project {
            sandbox_id: "dev".into(),
            project_id: "p".into()
        }),
        Some("dev")
    );
}
