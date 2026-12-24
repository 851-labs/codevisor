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
