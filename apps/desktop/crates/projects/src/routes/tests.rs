use super::*;
use crate::{
    MissingCheckout,
    catalog::{Catalog, Project},
    git::Checkout,
};

fn folder(machine: &str, published: bool) -> Project {
    serde_json::from_value(serde_json::json!({
        "id":"site", "name":"Site", "createdAt":"2026-01-01",
        "repoKey": published.then_some("host/team/site"),
        "repoUrl": published.then_some("git@host:team/site.git"),
        "locations":[{"serverId":machine,"id":"l", "projectId":"site","folderPath":"/folder","isGitRepository":published}]
    })).unwrap()
}

fn catalog(machine: &str, project: Project) -> Catalog {
    let mut catalog = Catalog::default();
    let mut peer = Catalog::default();
    peer.adopt(&project);
    catalog.include_peer(machine, peer);
    catalog
}

fn setup_routes(instance: &str) -> Routes {
    let local = client("to");
    let mut routes = Routes::new(local.clone(), Some("to".to_owned()));
    routes.replace(vec![entry("to", &local), entry("from", &client("from"))]);
    routes.peers()[0]
        .identify(Identity {
            id: "from".into(),
            machine_id: Some(instance.into()),
        })
        .unwrap();
    routes
}

#[test]
fn reopening_after_a_lost_push_reply_offers_clone_review_without_publishing_again() {
    let routes = setup_routes("one");
    let source = folder("from", false);
    let missing = MissingCheckout::from_peer(&routes, &source).unwrap();
    let projects = catalog("from", source);
    assert!(matches!(
        Checkout::resolve(&missing, &projects, &routes),
        Ok(Checkout::Publish(_))
    ));
    let saved = serde_json::to_value(&missing).unwrap();
    let restored = serde_json::from_value(saved).unwrap();
    let published = catalog("from", folder("from", true));
    let Ok(Checkout::Clone(target)) = Checkout::resolve(&restored, &published, &routes) else {
        panic!("Expected a fresh clone review")
    };
    assert!(target.checked().is_ok());
    assert!(Checkout::resolve(&missing, &published, &setup_routes("replaced")).is_err());
}

#[test]
fn saved_folder_setup_cannot_be_redirected_to_a_similar_machine_or_project() {
    let mut routes = setup_routes("one");
    let source = folder("from", false);
    let mut missing = MissingCheckout::from_peer(&routes, &source).unwrap();
    assert!(
        Checkout::resolve(&missing, &catalog("other", folder("other", false)), &routes).is_err()
    );
    let mut changed = source.clone();
    changed.id = "another".into();
    assert!(Checkout::resolve(&missing, &catalog("from", changed), &routes).is_err());
    let projects = catalog("from", source);
    missing.repo_key = "host/team/site".into();
    assert!(Checkout::resolve(&missing, &projects, &routes).is_err());
    missing.repo_key.clear();
    routes.revoke();
    assert!(Checkout::resolve(&missing, &projects, &routes).is_err());
}

#[test]
fn a_legacy_folder_without_source_proof_stays_unavailable() {
    let mut missing: MissingCheckout = serde_json::from_value(serde_json::json!({
        "name":"Site","machine_id":"to","repo_key":"","new_worktree":false
    }))
    .unwrap();
    assert!(!missing.can_setup());
    missing.repo_key = "host/team/site".into();
    assert!(missing.can_setup());
    assert!(
        serde_json::to_value(missing)
            .unwrap()
            .get("source")
            .is_none()
    );
}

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
        icon: None,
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
    assert_eq!(source.installation(), Some("first"));
    assert_eq!(remote.installation(), Some("second"));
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

#[test]
fn an_explicit_folder_can_be_chosen_while_a_verified_machines_projects_are_unavailable() {
    let client = Client::new("http://127.0.0.1:7890", None).unwrap();
    let mut routes = Routes::new(client.clone(), Some("home".to_owned()));
    assert!(!routes.current.allows_folder_picker(false));
    client
        .bind_local(&machine("home", Some("install")))
        .unwrap();
    assert!(routes.current.allows_folder_picker(false));
    assert!(routes.current.allows_folder_picker(true));
    routes.revoke();
    assert!(!routes.current.allows_folder_picker(false));
    assert!(!routes.current.allows_folder_picker(true));
}

#[test]
fn a_project_list_cannot_authorize_a_different_machine_for_the_folder_picker() {
    let client = Client::new("http://127.0.0.1:7891", None).unwrap();
    client
        .bind_local(&machine("first", Some("install")))
        .unwrap();
    let routes = Routes::new(client, Some("second".to_owned()));
    assert!(!routes.current.allows_folder_picker(true));
    assert!(!routes.current.allows_folder_picker(false));
}

#[test]
fn native_folder_selection_requires_a_live_matching_installation_on_the_viewers_platform() {
    let client = Client::new("http://127.0.0.1:7892", None).unwrap();
    let mut host = machine("home", Some("this-installation"));
    host.platform = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        os => os,
    }
    .into();
    client.bind_local(&host).unwrap();
    let mut routes = Routes::new(client, Some(host.id.clone()));
    assert!(routes.current.native_folders(&host));
    let mut peer = host.clone();
    peer.platform = if host.platform == "darwin" {
        "linux"
    } else {
        "darwin"
    }
    .into();
    assert!(!routes.current.native_folders(&peer));
    assert!(
        !routes
            .current
            .native_folders(&machine("home", Some("replaced")))
    );
    routes.revoke();
    assert!(!routes.current.native_folders(&host));
}
