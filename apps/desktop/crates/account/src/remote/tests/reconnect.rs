use super::*;

impl Fixture {
    fn pending(&self, id: &str) -> bool {
        self.remotes.destination_pending(&self.roster, id)
    }

    fn candidates(&self) -> Vec<String> {
        self.remotes.reconnect_candidates(&self.roster, None)
    }

    fn reject_reconnect(&mut self, id: &str, local: Option<&str>) {
        assert!(!self.remotes.reconnect(&self.roster, local, id, |_| {
            panic!("unexpected background connection")
        }));
    }

    fn reconnect(&mut self, id: &str) -> Arc<Attempt> {
        let mut work = None;
        assert!(self.remotes.reconnect(&self.roster, None, id, |attempt| {
            work = Some(attempt);
            Task::ready(())
        }));
        work.unwrap()
    }
}

#[tokio::test]
async fn identity_rejection_releases_only_the_exact_bridge_and_requires_an_explicit_redial() {
    let mut f = Fixture::new(json!([machine("A", 1), machine("B", 2)])).await;
    let attempt = f.start("A");
    let (ready, mut closed) = connection();
    let original = ready.client.connection_id();
    f.remotes.finish(&attempt, Ok(ready)).unwrap();
    let mut other = f.connected("B");

    assert!(!f.remotes.reject_identity("B", original));
    assert!(f.remotes.reject_identity("A", original));
    assert_eq!(closed.try_recv(), Err(TryRecvError::Closed));
    assert_eq!(other.try_recv(), Err(TryRecvError::Empty));
    assert!(!f.remotes.owns_connection(&f.roster, "A", original));
    assert_eq!(
        f.remotes.status(f.roster.get("A").unwrap()),
        Status::Connect
    );
    assert_eq!(
        f.remotes.status(f.roster.get("B").unwrap()),
        Status::Connected
    );
    f.reject_reconnect("A", None);

    disconnected(f.remotes.close(), &["B"]);
    f.remotes.configure(config("on", 7842));
    assert_eq!(f.candidates(), ["B"]);
    let retry = f.start("A");
    assert!(!f.remotes.reject_identity("A", original));
    let (replacement, mut lease) = connection();
    let current = replacement.client.connection_id();
    f.remotes.finish(&retry, Ok(replacement)).unwrap();
    assert!(!f.remotes.reject_identity("A", original));
    assert!(f.remotes.owns_connection(&f.roster, "A", current));
    assert_eq!(lease.try_recv(), Err(TryRecvError::Empty));
    disconnected(f.remotes.close(), &["A"]);
    f.remotes.configure(config("on", 7842));
    assert_eq!(f.candidates(), ["A", "B"]);
}

#[tokio::test]
async fn rejecting_a_runner_releases_the_sandbox_mapping_without_approving_a_changed_key() {
    let mut f = Fixture::new(json!([
        sandbox("old", 1, "codevisor-cloud"),
        sandbox("new", 2, "codevisor-cloud")
    ]))
    .await;
    let attempt = f.start_route("old", Some("box"));
    let (ready, mut closed) = connection();
    let id = ready.client.connection_id();
    f.remotes.finish(&attempt, Ok(ready)).unwrap();
    f.reject("new", Some("box"));
    assert!(f.remotes.reject_identity("old", id));
    assert_eq!(closed.try_recv(), Err(TryRecvError::Closed));
    assert!(f.change(sandbox("old", 3, "codevisor-cloud")).is_empty());
    f.remotes.pins = f.store.clone().reconcile(&f.roster, None).await;
    let old = f.roster.registration("old").unwrap();
    assert_eq!(f.remotes.status(old), Status::KeyChanged);
    assert!(f.remotes.review(old).is_some());
    f.reject("old", Some("box"));
    f.start_route("new", Some("box"));
}

#[tokio::test]
async fn only_previously_connected_desktops_reconnect_after_a_hub_outage() {
    let mut f = Fixture::new(json!([
        machine("B", 1),
        machine("A", 2),
        machine("new", 3),
        machine("failed", 4),
        sandbox("box", 5, "A")
    ]))
    .await;
    assert!(f.candidates().is_empty());
    let _b = f.connected("B");
    let _a = f.connected("A");
    let failed = f.start("failed");
    assert!(!f.pending("failed"));
    assert!(!f.pending("A"));
    assert!(
        matches!(f.remotes.finish(&failed, Err(anyhow::anyhow!("unreachable"))),
        Some(AccountEvent::DisconnectRemote(id)) if id == "failed")
    );
    let sandbox = f.start_route("box", Some("workspace"));
    assert!(matches!(f.remotes.finish(&sandbox, Ok(connection().0)),
        Some(AccountEvent::ConnectRemote { machine_id, .. }) if machine_id == "box"));
    assert!(f.candidates().is_empty());
    f.reject_reconnect("A", None);

    disconnected(f.remotes.close(), &["A", "B", "box"]);
    assert!(f.candidates().is_empty());
    f.remotes.configure(config("on", 7842));
    assert_eq!(f.candidates(), ["A", "B"]);
    assert_eq!(f.remotes.reconnect_candidates(&f.roster, Some("A")), ["B"]);
    f.reject_reconnect("A", Some("A"));
    for id in ["box", "new", "failed", "missing"] {
        f.reject_reconnect(id, None);
    }

    assert!(!f.pending("A"));
    let dial = f.reconnect("A");
    assert!(f.pending("A"));
    assert!(!f.pending("B"));
    assert!(!f.pending("missing"));
    assert_eq!(f.candidates(), ["B"]);
    f.reject_reconnect("A", None);
    assert!(
        matches!(f.remotes.finish(&dial, Err(anyhow::anyhow!("lost transport"))),
        Some(AccountEvent::DisconnectRemote(id)) if id == "A")
    );
    assert_eq!(f.candidates(), ["A", "B"]);
    assert!(!f.pending("A"));

    let mut next = Remotes::new(Arc::new(identity()), false, f.remotes.pins.clone());
    next.configure(config("on", 7842));
    assert!(next.reconnect_candidates(&f.roster, None).is_empty());
}

#[tokio::test]
async fn a_completed_review_cannot_approve_a_device_removed_during_confirmation() {
    let mut f = Fixture::new(json!([machine("A", 1)])).await;
    f.change(machine("A", 2));
    f.remotes.pins = f.store.clone().reconcile(&f.roster, None).await;
    let review = f.remotes.review(f.roster.get("A").unwrap()).unwrap();
    let confirmed = f
        .remotes
        .pins
        .as_ref()
        .unwrap()
        .confirm(review.clone())
        .await
        .unwrap();
    f.roster.apply(Change::Remove("A".into()));
    f.remotes.reviewed(&f.roster, &review, confirmed);
    f.change(machine("A", 2));
    assert_eq!(
        f.remotes.status(f.roster.get("A").unwrap()),
        Status::Connect
    );
    f.reject_reconnect("A", None);
}

#[tokio::test]
async fn reconnect_rechecks_presence_routes_and_trust_when_a_dial_is_requested() {
    let a = machine("A", 1);
    let mut f = Fixture::new(json!([a])).await;
    let _a = f.connected("A");
    f.roster.apply(Change::Offline("A".into()));
    disconnected(f.remotes.reconcile(&f.roster), &["A"]);
    assert!(f.candidates().is_empty());
    f.reject_reconnect("A", None);

    f.change(a.clone());
    assert_eq!(f.candidates(), ["A"]);
    let mut rerouted = a.clone();
    rerouted["tunnel"]["relayUrl"] = json!("https://unknown.example");
    f.change(rerouted);
    f.reject_reconnect("A", None);
    f.change(a.clone());
    f.remotes.configure(config("off", 7842));
    f.reject_reconnect("A", None);
    f.remotes.configure(config("on", 7842));
    let saved = f.remotes.pins.clone();
    f.remotes.pins = Err(crate::Problem::Network);
    f.reject_reconnect("A", None);
    f.remotes.pins = saved;

    let pending = f.reconnect("A");
    assert!(f.pending("A"));
    f.roster.apply(Change::Offline("A".into()));
    assert!(!f.pending("A"));
    f.change(a.clone());
    assert!(f.pending("A"));
    disconnected(f.change(machine("A", 2)), &["A"]);
    assert!(!f.pending("A"));
    assert!(f.remotes.finish(&pending, Ok(connection().0)).is_none());
    f.reject_reconnect("A", None);
    f.remotes.pins = f.store.clone().reconcile(&f.roster, None).await;
    assert!(!f.pending("A"));
    f.reject_reconnect("A", None);
    f.change(a);
    f.remotes.pins = f.store.clone().reconcile(&f.roster, None).await;
    assert_eq!(
        f.remotes.status(f.roster.get("A").unwrap()),
        Status::Connect
    );
    assert!(f.candidates().is_empty());
}

#[tokio::test]
async fn removal_or_conversion_to_a_sandbox_revokes_approval_even_if_the_same_key_returns() {
    let mut f = Fixture::new(json!([machine("A", 1), machine("B", 2)])).await;
    let _a = f.connected("A");
    let _b = f.connected("B");
    f.roster.apply(Change::Remove("A".into()));
    disconnected(f.change(sandbox("B", 2, "codevisor-cloud")), &["A", "B"]);
    f.change(machine("A", 1));
    f.change(machine("B", 2));
    assert!(f.candidates().is_empty());
    f.reject_reconnect("A", None);
    f.reject_reconnect("B", None);
}

#[tokio::test]
async fn identity_checks_end_with_the_approved_relay_and_do_not_follow_a_reused_device_id() {
    let mut f = Fixture::new(json!([machine("A", 1), machine("B", 2)])).await;
    let attempt = f.start("A");
    let (ready, _stop) = connection();
    let key = ready.client.connection_id();
    assert!(!f.remotes.owns_connection(&f.roster, "A", key));
    f.remotes.finish(&attempt, Ok(ready)).unwrap();
    assert!(f.remotes.owns_connection(&f.roster, "A", key));
    assert!(!f.remotes.owns_connection(&f.roster, "B", key));
    assert!(
        !f.remotes
            .owns_connection(&f.roster, "A", connection().0.client.connection_id())
    );
    let other = roster(json!([machine("A", 3)]));
    assert!(!f.remotes.owns_connection(&other, "A", key));
    f.remotes.close();
    assert!(!f.remotes.owns_connection(&f.roster, "A", key));
    f.remotes.configure(config("on", 7842));
    let _stop = f.connected("A");
    assert!(!f.remotes.owns_connection(&f.roster, "A", key));
}
