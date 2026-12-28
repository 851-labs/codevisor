use super::routes::check_identity;
use super::*;
use crate::editor::review::Review;
use serde_json::json;

fn fleet() -> Fleet {
    let machine = |id: &str, name: &str, online, current| {
        json!({
            "id": id, "name": name, "online": online, "isCurrent": current
        })
    };
    let mut sandbox = machine("sandbox", "Sandbox", true, false);
    sandbox["ephemeral"] = json!({"provider":"tart"});
    serde_json::from_value(json!({"machines":[
        machine("here", "Here", true, true),
        machine("peer", "Peer", true, false),
        machine("other", "Other", true, false),
        machine("off", "Offline", false, false),
        sandbox
    ]}))
    .unwrap()
}

fn identity(id: &str, instance: Option<&str>) -> Identity {
    serde_json::from_value(json!({
        "id":id, "name":"Desk", "machineId":instance
    }))
    .unwrap()
}

#[test]
fn new_bots_offer_connected_peers_only_and_forks_also_offer_fleet_peers() {
    let connected = |id: &str| id != "other";
    let create = fleet().peers(false, connected);
    assert_eq!(
        create.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        ["peer", "off"]
    );
    assert!(!create.last().unwrap().online);
    let forks = fleet().peers(true, connected);
    assert_eq!(
        forks.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        ["peer", "other", "off"]
    );
}

#[test]
fn an_id_that_also_names_another_machine_is_unsafe_for_a_fork() {
    let mut list = fleet();
    list.machines[0].name = "PeEr".into();
    assert!(list.peers(true, |_| true).iter().all(|m| m.id != "peer"));
}

#[test]
fn similarly_named_peers_are_distinguishable_without_rewriting_their_fleet_names() {
    let mut list = fleet();
    list.machines[1].name = "Studio".into();
    list.machines[2].name = "studio".into();
    let peers = list.peers(true, |_| true);
    assert_eq!(peers[0].label(), "Studio (peer)");
    assert_eq!(peers[1].label(), "studio (other)");
    assert_eq!(peers[0].name, "Studio");
    assert_eq!(peers[1].name, "studio");
}

#[test]
fn fork_targets_must_identify_servers_instead_of_cloud_placeholders_or_sandbox_profiles() {
    for id in ["cloud:device", "sandbox:profile", " peer", "a/b", ".."] {
        let mut list = fleet();
        list.machines[1].id = id.into();
        assert!(list.check(id, "Peer", true).is_err(), "{id}");
    }
}

#[test]
fn revalidation_fails_closed_for_a_missing_disconnected_or_replaced_peer() {
    for (id, name) in [
        ("here", "Here"),
        ("sandbox", "Sandbox"),
        ("missing", "Missing"),
        ("off", "Offline"),
        ("peer", "Former Name"),
    ] {
        assert!(fleet().check(id, name, true).is_err());
    }
    assert!(fleet().check("peer", "Peer", true).is_ok());
    let mut list = fleet();
    list.machines.push(list.machines[1].clone());
    assert!(list.check("peer", "Peer", false).is_err());
    assert!(check_identity("peer", "wrong").is_err());
    assert!(check_identity("peer", "peer").is_ok());
}

#[test]
fn only_a_create_uses_a_connected_peer_as_the_write_client() {
    let current = Client::new("http://127.0.0.1:10001", None).unwrap();
    let peer = Client::new("http://127.0.0.1:10002", None).unwrap();
    let options = BotEditorOptions::default().with_machine("peer", peer.clone());
    let machines = fleet().machines;
    let to = machines.iter().find(|m| m.id == "peer").unwrap();
    let bot: Bot = serde_json::from_value(json!({
        "id":"bot","name":"Ollie","sessionId":"chat","workspaceId":"home",
        "harnessId":"cli","createdAt":"2026-01-01"
    }))
    .unwrap();
    let create = options.delivery(&Target::Create, Some(to)).unwrap();
    assert_eq!(
        create.client(&current).connection_id(),
        peer.connection_id()
    );
    assert!(create.fork_machine().is_none());
    assert!(Review::remote(&create, "New", false).is_some());
    let fork = options
        .delivery(&Target::Fork(bot.clone()), Some(to))
        .unwrap();
    assert_eq!(
        fork.client(&current).connection_id(),
        current.connection_id()
    );
    assert_eq!(fork.fork_machine(), Some("peer"));
    assert!(Review::remote(&fork, "Fork", true).is_some());
    for target in [
        Target::Create,
        Target::Edit(bot.clone()),
        Target::Fork(bot.clone()),
    ] {
        let local = options.delivery(&target, None).unwrap();
        assert_eq!(
            local.client(&current).connection_id(),
            current.connection_id()
        );
        assert!(local.fork_machine().is_none());
        assert!(Review::remote(&local, "Local", false).is_none());
    }
    assert!(
        options
            .delivery(&Target::Edit(bot.clone()), Some(to))
            .is_err()
    );
    for machine in machines.iter().filter(|m| m.id != "peer") {
        assert!(options.delivery(&Target::Create, Some(machine)).is_err());
        let can_fork = options
            .delivery(&Target::Fork(bot.clone()), Some(machine))
            .is_ok();
        assert_eq!(can_fork, machine.id == "other");
    }
}

#[test]
fn editor_icons_follow_the_confirmed_machine_when_targets_change() {
    let home = Client::new("https://home.invalid", None).unwrap();
    let peer = Client::new("https://peer.invalid", None).unwrap();
    let mut host = EditorHost::default();
    host.set(
        BotEditorOptions::default()
            .with_machine("here", home.clone())
            .with_machine("peer", peer.clone()),
    );
    let (_, live) = host.snapshot(&home);
    let studio = serde_json::from_value(json!({
        "id": "here", "name": "Studio", "machineId": "first", "icon": "macstudio"
    }))
    .unwrap();
    let source = Route::home(home, studio, live).unwrap();
    let destination = serde_json::from_value(json!({
        "id": "peer", "name": "Laptop", "icon": "laptopcomputer", "isCurrent": false, "online": true
    }))
    .unwrap();
    assert_eq!(
        source.peer(&destination, peer).unwrap().icon(),
        Some("laptopcomputer")
    );
    assert_eq!(source.icon(), Some("macstudio"));
}

#[test]
fn open_sheets_follow_connection_lifetimes_without_losing_unrelated_routes() {
    let home = Client::new("https://home.invalid", None).unwrap();
    let peer = Client::new("https://peer.invalid", None).unwrap();
    let mut host = EditorHost::default();
    let local = BotEditorOptions::default().with_machine("here", home.clone());
    let connected = local.clone().with_machine("peer", peer.clone());
    host.set(connected.clone());
    let (_, live) = host.snapshot(&home);
    let info = |id| identity(id, Some("home-instance"));
    assert!(Route::home(home.clone(), info("peer"), live.clone()).is_err());
    let source = Route::home(home.clone(), info("here"), live).unwrap();
    let machines = fleet().machines;
    let to = &machines[1];
    let route = source.peer(to, peer.clone()).unwrap();
    assert!(source.peer(to, home.clone()).is_err());
    assert!(route.check_transfer_to(&source).is_ok());
    assert!(route.check_transfer_to(&route).is_err());
    assert!(source.check_transfer_to(&route).is_err());

    host.set(connected.clone().with_preferred_model("agent", "large"));
    assert!(route.check().is_ok());
    host.set(local.clone());
    assert!(route.check().is_err());
    assert!(source.check().is_ok());
    host.set(connected.clone());
    assert!(route.check().is_err());
    assert!(source.peer(to, peer.clone()).is_err());
    let (_, live) = host.snapshot(&home);
    let reopened = Route::home(home.clone(), info("here"), live).unwrap();
    assert!(reopened.peer(to, peer).is_ok());
    let replacement = Client::new("https://peer.invalid", None).unwrap();
    host.set(local.with_machine("peer", replacement.clone()));
    assert!(route.check().is_err());
    let next = source.peer(to, replacement).unwrap();
    assert!(next.check().is_ok());
    let other_home = Client::new("https://home.invalid", None).unwrap();
    host.set(connected.with_machine("here", other_home.clone()));
    assert!(source.check().is_err());
    assert!(next.check().is_err());
    let (_, live) = host.snapshot(&other_home);
    let current = Route::home(other_home, info("here"), live).unwrap();
    assert!(current.check().is_ok());
    drop(host);
    assert!(current.check().is_err());
}

#[test]
fn server_instance_pins_are_shared_across_editors_for_the_same_connection() {
    let client = Client::new("https://home.invalid", None).unwrap();
    let mut host = EditorHost::default();
    let options = BotEditorOptions::default().with_machine("here", client.clone());
    host.set(options.clone());
    let open = |host: &EditorHost, instance: Option<&str>| {
        let (_, live) = host.snapshot(&client);
        Route::home(client.clone(), identity("here", instance), live)
    };
    assert!(open(&host, None).is_err());
    assert!(open(&host, Some("first")).is_ok());
    host.set(options.with_preferred_model("cli", "one"));
    assert!(open(&host, Some("second")).is_err());
    assert!(open(&host, None).is_err());
    assert!(open(&host, Some("first")).is_ok());
}

#[test]
fn a_peer_cannot_alias_the_source_by_origin_or_server_instance() {
    let home = Client::new("https://home.invalid", None).unwrap();
    let alias = Client::new("https://home.invalid", None).unwrap();
    let peer = Client::new("https://peer.invalid", None).unwrap();
    let mut host = EditorHost::default();
    let local = BotEditorOptions::default().with_machine("here", home.clone());
    host.set(local.clone().with_machine("peer", alias));
    let (_, live) = host.snapshot(&home);
    let info = |id| identity(id, Some("same-instance"));
    assert!(Route::home(home.clone(), info("here"), live).is_err());

    host.set(local.with_machine("peer", peer.clone()));
    let (_, live) = host.snapshot(&home);
    let source = Route::home(home, info("here"), live).unwrap();
    let to = fleet().machines.remove(1);
    let route = source.peer(&to, peer.clone()).unwrap();
    let (_, live) = host.snapshot(&peer);
    Route::home(peer, info("peer"), live).unwrap();
    assert!(route.check().is_err());
    assert!(source.check().is_ok());
}

#[test]
fn a_forwarded_fork_cannot_silently_adopt_a_newly_connected_peer() {
    let home = Client::new("https://home.invalid", None).unwrap();
    let peer = Client::new("https://peer.invalid", None).unwrap();
    let mut host = EditorHost::default();
    let local = BotEditorOptions::default().with_machine("here", home.clone());
    host.set(local.clone());
    let (_, live) = host.snapshot(&home);
    let source = Route::home(home, identity("here", Some("source")), live).unwrap();
    let to = fleet().machines.remove(1);
    assert!(source.check_unconnected(&to).is_ok());
    host.set(local.with_machine("PEER", peer));
    assert!(source.check_unconnected(&to).is_err());
}

#[test]
fn a_remote_route_requires_exactly_one_current_machine_matching_the_source() {
    assert!(fleet().check_home("here").is_ok());
    assert!(fleet().check_home("peer").is_err());
    let mut changed = fleet();
    changed.machines[1].is_current = true;
    assert!(changed.check_home("here").is_err());
    let mut sandbox = fleet();
    sandbox.machines[0].ephemeral = Some(json!({"provider":"example"}));
    assert!(sandbox.check_home("here").is_err());
    let mut collision = fleet();
    collision.machines[1].id = "HERE".into();
    assert!(collision.check_home("here").is_err());
}
