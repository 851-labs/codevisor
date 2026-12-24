use super::*;

fn remotes() -> Remotes {
    let mut remotes = Remotes::new(Arc::new(identity()), false, Err(crate::Problem::Network));
    remotes.configure(config("on", 7842));
    remotes
}

fn select(remotes: &mut Remotes, roster: &Roster, id: &str) -> Arc<Attempt> {
    let machine = roster.get(id).unwrap();
    let mut pending = None;
    let pin = Trust::Verified(machine.target.public_key());
    let selection = remotes.select_with_trust(machine, None, pin, |attempt| {
        pending = Some(attempt);
        Task::ready(())
    });
    assert!(matches!(selection, Some(Selection::Started)));
    pending.unwrap()
}

fn connect(remotes: &mut Remotes, roster: &Roster, id: &str) -> oneshot::Receiver<()> {
    let attempt = select(remotes, roster, id);
    let (ready, lease) = connection_for(id, &format!("server-{id}"), "instance");
    assert!(matches!(
        remotes.finish(&attempt, Ok(ready)),
        Some(AccountEvent::ConnectRemote { machine_id, .. }) if machine_id == id
    ));
    lease
}

fn redial(remotes: &mut Remotes, roster: &Roster) -> Arc<Attempt> {
    disconnected(remotes.close(), &["A"]);
    assert!(remotes.can_resume(roster, None, "A"));
    remotes.configure(config("on", 7842));
    select(remotes, roster, "A")
}

#[test]
fn a_lost_response_preserves_only_an_existing_approval_in_this_session() {
    let mut roster = roster(json!([machine("A", 1)]));
    let mut active = remotes();
    let first = select(&mut active, &roster, "A");
    assert!(!active.can_resume(&roster, None, "A"));
    let lost = Err(anyhow::anyhow!("response lost"));
    assert!(matches!(
        active.finish(&first, lost),
        Some(AccountEvent::DisconnectRemote(_))
    ));
    assert!(!active.can_resume(&roster, None, "A"));

    let _lease = connect(&mut active, &roster, "A");
    assert!(active.can_resume(&roster, None, "A"));
    assert!(!active.can_resume(&roster, Some("A"), "A"));
    assert!(!remotes().can_resume(&roster, None, "A"));
    let retry = redial(&mut active, &roster);
    let same_text = anyhow::anyhow!(IdentityMismatch::Server.to_string());
    assert!(matches!(
        active.finish(&retry, Err(same_text)),
        Some(AccountEvent::DisconnectRemote(_))
    ));
    roster.apply(Change::Offline("A".into()));
    active.reconcile(&roster);
    assert!(active.can_resume(&roster, None, "A"));
    assert!(active.forget("A"));
    assert!(!active.can_resume(&roster, None, "A"));
}

#[test]
fn a_contextual_discovery_mismatch_requires_fresh_consent_and_cannot_bypass_key_review() {
    let machines = roster(json!([machine("A", 1)]));
    let mut active = remotes();
    let _lease = connect(&mut active, &machines, "A");
    let retry = redial(&mut active, &machines);
    let error = anyhow::Error::new(IdentityMismatch::Device).context("discovering server");
    assert!(
        matches!(active.finish(&retry, Err(error)), Some(AccountEvent::DisconnectRemote(id)) if id == "A")
    );
    active.reconcile(&machines);
    assert!(!active.can_resume(&machines, None, "A"));
    let changed = roster(json!([machine("A", 2)]));
    let pin = machines.get("A").unwrap().target.public_key();
    for trust in [Trust::Checking, Trust::Changed(pin), Trust::Verified(pin)] {
        assert!(
            active
                .select_with_trust(changed.get("A").unwrap(), None, trust, |_| {
                    panic!("unreviewed key")
                })
                .is_none()
        );
    }
    let _lease = connect(&mut active, &machines, "A");
    assert!(active.can_resume(&machines, None, "A"));
}

#[test]
fn reconnect_checks_the_discovered_server_and_installation_even_without_an_advertised_id() {
    let mut entry = machine("A", 1);
    entry["serverId"] = Value::Null;
    let machines = roster(json!([entry]));
    for (server, instance) in [("other", "instance"), ("server-A", "replacement")] {
        let mut active = remotes();
        let _lease = connect(&mut active, &machines, "A");
        let retry = redial(&mut active, &machines);
        let (replacement, mut closed) = connection_for("A", server, instance);
        assert!(
            matches!(active.finish(&retry, Ok(replacement)), Some(AccountEvent::DisconnectRemote(id)) if id == "A")
        );
        assert_eq!(closed.try_recv(), Err(TryRecvError::Closed));
        assert!(!active.can_resume(&machines, None, "A"));
    }
}

#[test]
fn a_changed_registration_revokes_approval_even_if_the_old_identity_returns() {
    let original = roster(json!([machine("A", 1)]));
    let mut other = machine("A", 1);
    other["serverId"] = json!("other");
    for change in [other, machine("A", 2), sandbox("A", 1, "codevisor-cloud")] {
        let mut active = remotes();
        let _lease = connect(&mut active, &original, "A");
        let changed = roster(json!([change]));
        assert!(!active.can_resume(&changed, None, "A"));
        disconnected(active.reconcile(&changed), &["A"]);
        assert!(!active.can_resume(&original, None, "A"));
    }
}

#[test]
fn removal_cancels_only_that_device_and_late_results_cannot_act_on_its_replacement() {
    let machines = roster(json!([machine("A", 1), machine("B", 2)]));
    let mut active = remotes();
    let _first = connect(&mut active, &machines, "A");
    let stale = redial(&mut active, &machines);
    let mut other = connect(&mut active, &machines, "B");
    assert!(active.forget("A"));
    assert!(!active.forget("A"));
    assert!(!active.can_resume(&machines, None, "A"));
    let current = select(&mut active, &machines, "A");
    let (late, mut closed) = connection();
    assert!(active.finish(&stale, Ok(late)).is_none());
    assert_eq!(closed.try_recv(), Err(TryRecvError::Closed));
    assert!(!active.can_resume(&machines, None, "A"));
    let (ready, mut lease) = connection();
    assert!(matches!(
        active.finish(&current, Ok(ready)),
        Some(AccountEvent::ConnectRemote { .. })
    ));
    assert!(
        active
            .finish(&stale, Err(IdentityMismatch::Server.into()))
            .is_none()
    );
    assert!(active.can_resume(&machines, None, "A"));
    assert!(active.forget("A"));
    assert_eq!(lease.try_recv(), Err(TryRecvError::Closed));
    assert!(active.can_resume(&machines, None, "B"));
    assert_eq!(other.try_recv(), Err(TryRecvError::Empty));
}

#[test]
fn a_live_bridge_rejection_survives_a_hub_disconnect_before_the_notification_is_handled() {
    let machines = roster(json!([machine("A", 1)]));
    let mut active = remotes();
    let attempt = select(&mut active, &machines, "A");
    let (mut ready, _lease) = connection();
    let (reject, rejected) = watch::channel(false);
    ready.proof.rejected = rejected;
    let id = ready.client.connection_id();
    active.finish(&attempt, Ok(ready)).unwrap();
    let (monitored, rejected) = active.monitor("A").unwrap();
    assert_eq!(monitored, id);
    assert!(active.can_resume(&machines, None, "A"));
    reject.send_replace(true);
    assert!(*rejected.borrow());
    assert!(!active.can_resume(&machines, None, "A"));
    disconnected(active.close(), &["A"]);
    active.configure(config("on", 7842));
    assert!(!active.can_resume(&machines, None, "A"));
    assert!(active.monitor("A").is_none());
    assert!(!active.reject_identity("A", id));
}
