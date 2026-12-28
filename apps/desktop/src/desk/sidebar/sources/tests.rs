use super::*;
use crate::profile::Preferences;
use serde_json::json;

#[test]
fn only_active_rows_on_disconnected_machines_conflict_with_live_membership() {
    let saved = Offer::fixture(&["work"], &mut Preferences::default(), None);
    let offers = std::slice::from_ref(&saved);
    assert!(!sole_owner("mac", "WORK", std::iter::empty(), offers));
    assert!(sole_owner("mac", "other", std::iter::empty(), offers));
    assert!(sole_owner("server", "work", std::iter::empty(), offers));

    let archive = Offer::archive_fixture("work", "2026-04-02");
    assert!(sole_owner("mac", "work", std::iter::empty(), &[archive]));
}

#[test]
fn a_live_peer_supersedes_its_saved_rows_even_after_removing_a_workspace() {
    let offers = [Offer::fixture(&["work"], &mut Preferences::default(), None)];
    let mut peer = Navigation::default();
    assert!(sole_owner(
        "mac",
        "work",
        [("server", &peer)].into_iter(),
        &offers
    ));

    peer.workspaces.push(
        serde_json::from_value(json!({
            "id": "WORK", "name": "Work", "handle": "work", "projectId": "p",
            "serverId": "server", "isArchived": false, "createdAt": ""
        }))
        .unwrap(),
    );
    assert!(!sole_owner(
        "mac",
        "work",
        [("server", &peer)].into_iter(),
        &offers
    ));
}
