use super::*;

fn local_guest() -> (Owner, Owner, MachineAccess, BotLists) {
    let home = owner("home", Route::Development);
    let remote = peer("device");
    let mut trusted = keys();
    trusted.sandboxes.insert(
        "device".into(),
        desktop_account::SandboxDevice {
            provider: "daytona".into(),
            owner_device_id: "codevisor-cloud".into(),
        },
    );
    let mut saved = BotLists::default();
    assert!(saved.replace(
        &remote,
        &list(&remote, Some("Bay")),
        &access(&trusted, &[&home, &remote])
    ));
    (home, remote, trusted, saved)
}

#[test]
fn sandbox_bot_names_wait_for_ownership_resolution_on_cold_launch() {
    let (home, remote, trusted, saved) = local_guest();
    let data = serde_json::to_vec(&saved).unwrap();
    let restored: BotLists = serde_json::from_slice(&data).unwrap();
    let peers = [&home];
    let scope = access(&trusted, &peers);
    let key = |_: &str| Some("live-registration".to_string());
    assert!(restored.for_desk(&home, &scope).is_empty());
    let targets = restored.guests(&scope, key);
    assert_eq!(targets.len(), 1);
    let target = &targets[0];
    assert_eq!(target.workspaces, ["bots"]);
    assert_eq!(target.device, "device");
    assert_eq!(target.public_key, "live-registration");
    assert!(
        !String::from_utf8(data)
            .unwrap()
            .contains(&target.public_key)
    );
    assert!(restored.guests(&scope, |_| None).is_empty());
    assert!(
        restored
            .guests(&access(&trusted, &[&home, &remote]), key)
            .is_empty()
    );
}

#[test]
fn changed_sandbox_registrations_cannot_degrade_into_persistent_connect_offers() {
    let (home, _, trusted, saved) = local_guest();
    let mut changed = trusted.clone();
    changed.sandboxes.get_mut("device").unwrap().owner_device_id = "mac".into();
    let mut converted = trusted.clone();
    converted.sandboxes.clear();
    converted.connectable.insert("device".into());
    let mut untrusted = trusted;
    untrusted.verified_keys.remove("device");
    let peers = [&home];
    for next in [changed, converted, untrusted] {
        let scope = access(&next, &peers);
        assert!(saved.for_desk(&home, &scope).is_empty());
        assert!(
            saved
                .guests(&scope, |_| Some("unexpected".into()))
                .is_empty()
        );
    }
}

#[test]
fn ordinary_saved_bots_do_not_authorize_waking_an_ephemeral_device() {
    let (home, remote, trusted, _) = local_guest();
    let mut saved = BotLists::default();
    assert!(saved.replace(
        &remote,
        &list(&remote, Some("Bay")),
        &access(&keys(), &[&home, &remote])
    ));
    let peers = [&home];
    let scope = access(&trusted, &peers);
    assert!(saved.for_desk(&home, &scope).is_empty());
    assert!(
        saved
            .guests(&scope, |_| Some("unexpected".into()))
            .is_empty()
    );
}
