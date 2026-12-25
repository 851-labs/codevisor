use super::*;

fn relay(port: u16) -> Client {
    Client::remote(&format!("http://127.0.0.1:{port}"), "fixture".into()).unwrap()
}

#[test]
fn peer_access_requires_unique_approved_connections_and_an_approved_source() {
    let mut routes = ProjectRoutes::default();
    let source = Machine::fixture(&routes, "local").source;
    let local = ("local".to_owned(), source.client.clone());
    let peer = ("peer".to_owned(), relay(4002));
    let direct = Client::new("https://example.invalid", None).unwrap();
    let anonymous = Client::new("http://127.0.0.1:4005", None).unwrap();
    routes.replace(vec![
        peer.clone(),
        local.clone(),
        ("direct".into(), direct),
        ("unverified".into(), anonymous),
        ("cloud:placeholder".into(), relay(4006)),
        ("wrong|route".into(), relay(4007)),
    ]);
    let targets = routes.snapshot.destinations(&source);
    assert_eq!(targets.len(), 1);
    assert_eq!(targets[0].client.connection_id(), peer.1.connection_id());

    for extra in [
        ("PEER".to_owned(), relay(4003)),
        ("other".to_owned(), peer.1.clone()),
        ("same-origin".to_owned(), relay(4002)),
        ("local".to_owned(), relay(4004)),
    ] {
        routes.replace(vec![local.clone(), peer.clone(), extra]);
        assert!(routes.snapshot.destinations(&source).is_empty());
    }
    routes.replace(vec![peer.clone()]);
    assert!(routes.snapshot.destinations(&source).is_empty());
    routes.replace(Vec::new());
    assert!(routes.snapshot.source_id(&peer.1).is_err());
}

#[test]
fn stale_snapshots_stay_revoked_after_the_same_connection_is_readded() {
    let mut routes = ProjectRoutes::default();
    let local = (
        "local".to_owned(),
        Client::new("http://127.0.0.1:4001", None).unwrap(),
    );
    let peer = ("peer".to_owned(), relay(4002));
    routes.replace(vec![local.clone(), peer.clone()]);
    let old = routes.clone();
    let checkout = Machine::fixture(&routes, "peer");
    routes.replace(vec![peer.clone(), local.clone()]);
    assert!(old.check().is_ok() && checkout.check().is_ok());
    routes.replace(vec![local.clone(), ("peer".into(), relay(4002))]);
    assert!(old.check().is_err() && checkout.check().is_err());
    routes.replace(vec![local.clone(), peer]);
    assert!(checkout.check().is_err());
    let fresh = Machine::fixture(&routes, "peer");
    assert!(fresh.check().is_ok());
    routes.replace(vec![local]);
    assert!(fresh.check().is_err());
}

#[test]
fn a_live_peer_must_match_both_server_and_pinned_instance() {
    let pin = OnceLock::new();
    let info = |id: &str, instance: &str| Identity {
        id: id.into(),
        machine_id: instance.into(),
    };
    for bad in [info("other", "a"), info("peer", ""), info("PEER", "a")] {
        assert!(bad.bind(Some("peer"), &pin).is_err());
    }
    assert!(info("peer", "a").bind(Some("peer"), &pin).is_ok());
    assert!(info("peer", "b").bind(Some("peer"), &pin).is_err());
}

#[test]
fn roster_rejects_offline_sandbox_duplicate_and_mismatched_machines() {
    let current = json!({"id":"local", "name":"Local", "isCurrent":true, "online":true});
    let peer = json!({"id":"peer", "name":"Peer", "isCurrent":false, "online":true});
    let allowed = |machines: Vec<Value>| {
        let roster: Roster = serde_json::from_value(json!({"machines":machines})).unwrap();
        roster.allows("local", "peer")
    };
    assert!(allowed(vec![current.clone(), peer.clone()]));
    assert!(!allowed(vec![peer.clone()]));
    for (field, value) in [
        ("online", json!(false)),
        ("isCurrent", json!(true)),
        ("ephemeral", json!({"provider":"sandbox"})),
        ("id", json!("PEER")),
    ] {
        let mut changed = peer.clone();
        changed[field] = value;
        assert!(!allowed(vec![current.clone(), changed.clone()]));
        assert!(!allowed(vec![current.clone(), peer.clone(), changed]));
    }
}

#[test]
fn duplicate_instances_are_excluded_and_identical_machine_names_are_disambiguated() {
    let routes = ProjectRoutes::default();
    let mut named = Machine::fixture(&routes, "other");
    Arc::get_mut(&mut named.target).unwrap().info.name = "Local".into();
    let mut alias = Machine::fixture(&routes, "alias");
    Arc::get_mut(&mut alias.target)
        .unwrap()
        .info
        .identity
        .machine_id = "peer-instance".into();
    let mut machines = vec![
        Machine::fixture(&routes, "local"),
        Machine::fixture(&routes, "peer"),
        named,
        alias,
    ];
    let mut warnings = Vec::new();
    Machine::disambiguate(&mut machines, &mut warnings);
    assert_eq!(
        machines.iter().map(Machine::name).collect::<Vec<_>>(),
        ["local (local)", "Local (other)"]
    );
    assert!(!warnings.is_empty());
}

#[test]
fn live_project_events_only_refresh_the_current_client_or_a_configured_checkout_peer() {
    let mut routes = ProjectRoutes::default();
    let home = Client::new("http://localhost:4001", None).unwrap();
    let peer = relay(4002);
    assert!(routes.watches(&home, home.connection_id()));
    assert!(!routes.watches(&home, peer.connection_id()));
    routes.replace(vec![
        ("home".into(), home.clone()),
        ("peer".into(), peer.clone()),
    ]);
    assert!(routes.watches(&home, peer.connection_id()));
    assert!(!routes.watches(&home, relay(4002).connection_id()));
    let old = routes.clone();
    routes.replace(vec![("home".into(), home.clone())]);
    assert!(!routes.watches(&home, peer.connection_id()));
    assert!(!old.watches(&home, peer.connection_id()));
}
