use super::*;

async fn active() -> (Fixture, desktop_core::ConnectionId) {
    let mut machine = sandbox("box", 1, "codevisor-cloud");
    machine["serverId"] = json!("box");
    let mut f = Fixture::new(json!([machine])).await;
    let attempt = f.start_route("box", Some("sandbox"));
    let (ready, _closed) = connection_for("box", "box", "instance");
    let connection = ready.client.connection_id();
    f.remotes.finish(&attempt, Ok(ready)).unwrap();
    (f, connection)
}

#[tokio::test]
async fn a_disappearing_cloud_sandbox_retains_the_live_route_but_no_ordinary_reconnect_right() {
    let (mut f, connection) = active().await;
    let key = f
        .roster
        .registration("box")
        .unwrap()
        .target
        .public_key()
        .to_owned();
    f.roster.apply(Change::Remove("box".into()));
    let events = f.remotes.reconcile(&f.roster);
    let [AccountEvent::SandboxInterrupted(lost)] = events.as_slice() else {
        panic!("expected an isolated recovery route")
    };
    assert_eq!(lost.device, "box");
    assert_eq!(lost.connection, connection);
    assert_eq!(lost.provider, "daytona");
    assert_eq!(lost.sandbox, "sandbox");
    assert_eq!(lost.public_key, key);
    assert!(!format!("{events:?}").contains(&key));
    assert!(f.remotes.reconnect_candidates(&f.roster, None).is_empty());
    assert!(f.remotes.reconcile(&f.roster).is_empty());
}

#[tokio::test]
async fn hub_loss_preserves_the_original_connection_once() {
    let (mut f, id) = active().await;
    let events = f.remotes.interrupt(&f.roster);
    assert!(
        matches!(events.as_slice(), [AccountEvent::SandboxInterrupted(lost)] if lost.connection==id)
    );
    assert!(f.remotes.interrupt(&f.roster).is_empty());
}

#[tokio::test]
async fn explicit_shutdown_or_replaced_credentials_cannot_start_sandbox_recovery() {
    let (mut f, _) = active().await;
    disconnected(f.remotes.close(), &["box"]);
    let (mut f, _) = active().await;
    let mut replacement = sandbox("box", 2, "codevisor-cloud");
    replacement["serverId"] = json!("box");
    disconnected(f.change(replacement), &["box"]);
}

#[tokio::test]
async fn a_known_full_server_can_offer_its_interrupted_chat_without_automatic_reconnect() {
    for owner in ["codevisor-cloud", "host"] {
        let mut guest = sandbox("A", 1, owner);
        guest["serverId"] = json!("server-A");
        let mut f = Fixture::new(json!([guest, machine("host", 2)])).await;
        let start = f.start_route("A", Some("workspace-box"));
        let (ready, _closed) = connection();
        let id = ready.client.connection_id();
        f.remotes.finish(&start, Ok(ready)).unwrap();
        let events = f.remotes.interrupt(&f.roster);
        assert!(
            matches!(events.as_slice(),[AccountEvent::SandboxInterrupted(lost)] if lost.connection==id && lost.sandbox=="workspace-box")
        );
        assert!(f.remotes.reconnect_candidates(&f.roster, None).is_empty());
    }
}

#[tokio::test]
async fn a_missing_registration_cannot_grant_a_full_server_wake() {
    let mut guest = sandbox("A", 1, "codevisor-cloud");
    guest["serverId"] = json!("server-A");
    let mut f = Fixture::new(json!([guest])).await;
    let start = f.start_route("A", Some("sandbox"));
    let (ready, _closed) = connection();
    let id = ready.client.connection_id();
    f.remotes.finish(&start, Ok(ready)).unwrap();
    assert_eq!(
        f.remotes.connection_sandbox(&f.roster, "A", id),
        Some("sandbox")
    );
    assert!(f.remotes.connection_sandbox(&f.roster, "B", id).is_none());
    f.roster.apply(Change::Remove("A".into()));
    assert!(f.remotes.connection_sandbox(&f.roster, "A", id).is_none());
    disconnected(f.remotes.reconcile(&f.roster), &["A"]);
}

#[tokio::test]
async fn an_offline_presence_change_offers_a_full_server_wake_once() {
    for owner in ["codevisor-cloud", "host"] {
        let mut guest = sandbox("A", 1, owner);
        guest["serverId"] = json!("server-A");
        let mut f = Fixture::new(json!([guest, machine("host", 2)])).await;
        let start = f.start_route("A", Some("workspace-box"));
        let (ready, _closed) = connection();
        let id = ready.client.connection_id();
        f.remotes.finish(&start, Ok(ready)).unwrap();
        assert!(f.roster.apply(Change::Offline("A".into())));
        let events = f.remotes.reconcile(&f.roster);
        assert!(
            matches!(events.as_slice(), [AccountEvent::SandboxInterrupted(lost)]
                if lost.connection == id && lost.device == "A" && lost.server == "server-A"
                    && lost.sandbox == "workspace-box" && lost.owner_device == owner)
        );
        assert!(f.remotes.reconcile(&f.roster).is_empty());
        assert!(f.remotes.reconnect_candidates(&f.roster, None).is_empty());
    }
}
