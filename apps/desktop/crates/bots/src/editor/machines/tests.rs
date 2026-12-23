use super::*;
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
fn revalidation_fails_closed_for_a_missing_disconnected_or_replaced_peer() {
    for id in ["here", "sandbox", "missing", "off"] {
        assert!(fleet().check(id, true).is_err());
    }
    assert!(fleet().check("peer", true).is_ok());
    let mut list = fleet();
    list.machines.push(list.machines[1].clone());
    assert!(list.check("peer", false).is_err());
    assert!(check_identity("peer", "wrong").is_err());
    assert!(check_identity("peer", "peer").is_ok());
}

#[test]
fn only_a_create_uses_a_connected_peer_as_the_write_client() {
    // Construct in-memory connections only. Nothing sends a request.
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
    let fork = options
        .delivery(&Target::Fork(bot.clone()), Some(to))
        .unwrap();
    assert_eq!(
        fork.client(&current).connection_id(),
        current.connection_id()
    );
    assert_eq!(fork.fork_machine(), Some("peer"));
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
