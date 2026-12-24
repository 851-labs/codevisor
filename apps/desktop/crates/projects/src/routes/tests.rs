use super::*;

fn entry(id: &str, client: &Client) -> (String, String, Client) {
    (id.into(), format!("Machine {id}"), client.clone())
}

fn client(id: &str) -> Client {
    Client::new(&format!("https://{id}.invalid"), None).unwrap()
}

fn machine(id: &str, instance: Option<&str>) -> navigation::Machine {
    navigation::Machine {
        machine_id: instance.map(str::to_owned),
        id: id.into(),
        name: "Laptop".into(),
        platform: "darwin".into(),
        version: "1".into(),
        features: Vec::new(),
    }
}

#[test]
fn a_sandbox_can_share_the_composer_connection_or_use_one_distinct_host() {
    let composer = (machine("source", Some("first")), client("source"));
    let (shared, host) = Routes::pinned_pair(composer.clone(), composer.clone()).unwrap();
    assert!(shared.current.same(&host));
    let target = (machine("host", Some("second")), client("host"));
    let (routes, remote) = Routes::pinned_pair(composer.clone(), target.clone()).unwrap();
    let source = routes.current.clone();
    assert_eq!(
        source.checked().unwrap().connection_id(),
        composer.1.connection_id()
    );
    assert_eq!(
        remote.checked().unwrap().connection_id(),
        target.1.connection_id()
    );
    assert_eq!(remote.name.as_deref(), Some("Laptop (host)"));
    drop(routes);
    assert!(source.checked().is_err());
    assert!(remote.checked().is_err());
    assert!(host.checked().is_ok());
}

#[test]
fn sandbox_routes_reject_replacements_aliases_and_missing_installation_ids() {
    let composer = (machine("source", Some("first")), client("source"));
    for target in [
        (machine("source", Some("replacement")), composer.1.clone()),
        (machine("other", Some("second")), composer.1.clone()),
        (machine("SOURCE", Some("second")), client("host")),
        (machine("host", Some("FIRST")), client("host")),
        (machine("host", Some("second")), client("source")),
        (machine("host", None), client("host")),
        (machine("host", Some("bad/instance")), client("host")),
    ] {
        assert!(Routes::pinned_pair(composer.clone(), target).is_err());
    }
}

#[test]
fn changing_targets_invalidates_outstanding_folder_selections_even_when_switching_back() {
    let home = client("home");
    let peer = client("peer");
    let choices = vec![entry("home", &home), entry("peer", &peer)];
    let mut routes = Routes::new(home.clone(), Some("home".into()));
    routes.replace(choices.clone());
    let old_home = routes.current.clone();
    let destination = routes.peers().pop().unwrap();
    assert!(routes.select(&destination));
    assert!(old_home.checked().is_err());
    assert_eq!(
        routes.current.checked().unwrap().connection_id(),
        peer.connection_id()
    );
    assert!(!routes.replace(choices));
    assert!(destination.checked().is_ok());
    assert!(!routes.select(&old_home));
    let current_home = routes.peers().pop().unwrap();
    assert!(routes.select(&current_home));
    assert!(destination.checked().is_err());
    assert_eq!(
        routes.current.checked().unwrap().connection_id(),
        home.connection_id()
    );
}

#[test]
fn identical_machine_names_are_distinguishable_and_reordering_keeps_the_connection() {
    let home = client("home");
    let peer = client("peer");
    let mut routes = Routes::new(home.clone(), Some("home".into()));
    let mut choices = vec![
        ("home".into(), "Laptop".into(), home),
        ("peer".into(), "Laptop".into(), peer),
    ];
    routes.replace(choices.clone());
    let initial = routes.current.clone();
    assert_eq!(initial.name.as_deref(), Some("Laptop (home)"));
    assert_eq!(routes.peers()[0].name.as_deref(), Some("Laptop (peer)"));
    choices.reverse();
    assert!(!routes.replace(choices));
    assert!(routes.current.same(&initial));
    assert!(initial.live());
}

#[test]
fn a_renamed_machine_still_has_to_match_its_original_identity() {
    let home = client("home");
    let mut routes = Routes::new(home.clone(), Some("home".into()));
    routes.replace(vec![entry("home", &home)]);
    let old = routes.current.clone();
    let identity = |instance: &str| Identity {
        id: "home".into(),
        machine_id: Some(instance.into()),
    };
    old.identify(identity("first")).unwrap();
    routes.replace(vec![("home".into(), "New name".into(), home)]);
    assert!(!old.live());
    assert!(routes.current.identify(identity("other")).is_err());
    assert!(routes.current.identify(identity("first")).is_ok());
}

#[test]
fn replacing_either_end_of_an_add_revokes_the_selected_connection_with_no_fallback() {
    for replaced in ["home", "peer"] {
        let home = client("home");
        let peer = client("peer");
        let choices = vec![entry("home", &home), entry("peer", &peer)];
        let mut routes = Routes::new(home.clone(), Some("home".into()));
        routes.replace(choices.clone());
        let destination = routes.peers().pop().unwrap();
        assert!(routes.select(&destination));
        let mut changed = choices.clone();
        changed
            .iter_mut()
            .find(|(id, _, _)| id == replaced)
            .unwrap()
            .2 = client(replaced);
        routes.replace(changed);
        assert!(destination.checked().is_err());
        assert!(routes.choices().is_empty());
        routes.replace(choices);
        assert!(routes.current.checked().is_err());
    }
}

#[test]
fn a_reconnected_peer_cannot_reauthorize_an_old_menu_or_job() {
    let home = client("home");
    let peer = client("peer");
    let mut routes = Routes::new(home.clone(), None);
    let choices = vec![entry("home", &home), entry("peer", &peer)];
    routes.replace(choices.clone());
    let original = routes.peers().pop().unwrap();
    routes.replace(vec![entry("home", &home)]);
    routes.replace(choices);
    assert!(!routes.select(&original));
    assert!(original.checked().is_err());
    assert!(routes.peers()[0].checked().is_ok());
}

#[test]
fn a_verified_route_requires_both_the_server_and_the_same_machine_instance() {
    let home = client("home");
    let mut routes = Routes::new(home.clone(), Some("home".into()));
    routes.replace(vec![entry("home", &home)]);
    let identify = |server: &str, instance: &str| {
        routes.current.identify(Identity {
            id: server.into(),
            machine_id: Some(instance.into()),
        })
    };
    assert!(identify("other", "two").is_err());
    assert!(identify("home", "one").is_ok());
    assert!(identify("home", "two").is_err());
}

#[test]
fn missing_or_ambiguous_verified_routes_do_not_leave_the_original_client_authorized() {
    let home = client("home");
    let peer = client("peer");
    for choices in [
        vec![],
        vec![entry("home", &peer)],
        vec![entry("alias", &home)],
        vec![entry("home", &home), entry("HOME", &peer)],
        vec![entry("home", &home), entry("other", &home)],
        vec![entry("home", &home), entry("peer", &client("home"))],
    ] {
        let mut routes = Routes::new(home.clone(), Some("home".into()));
        routes.replace(choices);
        assert!(routes.current.checked().is_err());
        assert!(routes.choices().is_empty());
    }
}
