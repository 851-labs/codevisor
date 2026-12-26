use super::*;
use checks::{Checks, Endpoint};

fn initial() -> (ChatMachines, Checks, Endpoint, Peer) {
    let mut data = data();
    data.catalog.vendors.capabilities.push("containers".into());
    let composer = host(data.info.as_ref().unwrap());
    let peer = studio().peer();
    let here = Endpoint::Machine(composer.client.connection_id());
    let (list, checks) = ChatMachines::checking(
        data,
        composer,
        None,
        &[("there".into(), peer.host.client.clone())],
    )
    .unwrap();
    (list, checks, here, peer)
}

fn pending() -> (ChatMachines, Checks, Endpoint, Endpoint) {
    let (mut list, mut checks, here, peer) = initial();
    let there = Endpoint::Machine(peer.host.client.connection_id());
    checks.accept_peer(&mut list, "there", Some(peer));
    (list, checks, here, there)
}

fn answer(rows: serde_json::Value) -> Option<Availability> {
    Some(from_value(json!({"profiles":rows})).unwrap())
}

#[test]
fn progressive_profiles_match_the_check_to_the_exact_connection() {
    let (mut list, mut checks, here, there) = pending();
    let foreign = Endpoint::Machine(studio().peer().host.client.connection_id());
    checks.accept(&mut list, foreign, answer(json!([{"profileId":"vm"}])));
    checks.accept(
        &mut list,
        Endpoint::Cloud,
        answer(json!([{"profileId":"vm"}])),
    );
    assert!(list.reserve(request()).is_err());
    checks.accept(
        &mut list,
        here,
        answer(json!([{"profileId":"vm","disabledReason":"Runs on another Mac"}])),
    );
    assert!(list.profile("container").unwrap().is_available());
    assert_eq!(
        list.profile("vm").unwrap().availability,
        ChatAvailability::Checking
    );
    assert!(list.checks_pending());
    checks.accept(&mut list, there, answer(json!([{"profileId":"vm"}])));
    assert!(list.reserve(request()).is_ok());
    assert!(!list.checks_pending());
    checks.accept(&mut list, there, None);
    assert!(list.reserve(request()).is_ok());
}

#[test]
fn progressive_profiles_ready_remote_can_proceed_when_the_current_host_is_slow() {
    let (mut list, mut checks, here, there) = pending();
    checks.accept(
        &mut list,
        there,
        answer(json!([{"profileId":"vm"},{"profileId":"container"}])),
    );
    assert!(list.checks_pending());
    assert!(list.reserve(request()).is_ok());
    assert!(!list.profile("container").unwrap().is_available());
    checks.accept(&mut list, here, None);
    assert!(list.reserve(request()).is_ok());
    assert!(!list.checks_pending());
    assert!(!list.profile("container").unwrap().is_available());
    list.reset_profile_checks();
    assert!(list.reserve(request()).is_err());
    assert!(list.restore(request()).is_err());
}

#[test]
fn progressive_profiles_reject_conflicting_or_stale_answers() {
    let (mut list, mut checks, _, there) = pending();
    checks.accept(
        &mut list,
        there,
        answer(json!([{"profileId":"vm"},{"profileId":"vm","disabledReason":"Unavailable"}])),
    );
    assert!(list.reserve(request()).is_err());
    assert!(list.restore(request()).is_err());
    assert!(matches!(
        list.profile("vm").unwrap().availability,
        ChatAvailability::Unavailable(_)
    ));

    let (mut list, mut checks, _, there) = pending();
    list.profiles
        .iter_mut()
        .find(|row| row.id == "vm")
        .unwrap()
        .account_id = None;
    checks.accept(&mut list, there, answer(json!([{"profileId":"vm"}])));
    assert!(list.reserve(request()).is_err());
}

#[test]
fn progressive_profiles_wait_for_the_original_host_even_if_an_answer_arrives_first() {
    let (mut list, mut checks, here, peer) = initial();
    let there = Endpoint::Machine(peer.host.client.connection_id());
    checks.accept(&mut list, here, answer(json!([])));
    checks.accept(&mut list, there, answer(json!([])));
    assert!(list.profile("container").unwrap().is_available());
    assert_eq!(
        list.profile("vm").unwrap().availability,
        ChatAvailability::Checking
    );
    assert!(list.reserve(request()).is_err());
    checks.accept_peer(&mut list, "there", Some(peer));
    assert!(list.machine("there").unwrap().is_available());
    assert!(list.reserve(request()).is_err());
    checks.accept(&mut list, there, answer(json!([])));
    assert!(list.reserve(request()).is_ok());
}

#[test]
fn progressive_profiles_ignore_unavailable_and_replaced_peers() {
    for replacement in [None, Some(studio().peer())] {
        let (mut list, mut checks, here, peer) = initial();
        let there = Endpoint::Machine(peer.host.client.connection_id());
        checks.accept_peer(&mut list, "there", replacement);
        checks.accept_peer(&mut list, "there", Some(peer));
        checks.accept(&mut list, here, answer(json!([])));
        checks.accept(&mut list, there, answer(json!([])));
        assert!(!list.checks_pending());
        assert!(list.profile("container").unwrap().is_available());
        assert!(!list.machine("there").unwrap().is_available());
        assert!(list.reserve(request()).is_err());
        assert!(list.restore(request()).is_err());
    }
}

#[test]
fn progressive_profiles_reject_another_installation_with_the_same_device_and_server() {
    let original = info("there", "peer");
    let mut replacement = original.clone();
    replacement.machine_id = Some("replacement".into());
    let client = host(&original).client;
    assert!(Host::new(client, &replacement).is_err());
    let unverified = Client::new("https://example.invalid", None).unwrap();
    assert!(Host::new(unverified, &original).is_err());
}
