mod guests;
use super::super::Selections;
use super::*;
use serde_json::json;

fn owner(server: &str, route: Route) -> Owner {
    Owner {
        server: server.into(),
        instance: Some("machine".into()),
        runner: None,
        route,
    }
}

fn peer(device: &str) -> Owner {
    owner(
        "studio",
        Route::Relay {
            account: "current".into(),
            device: device.into(),
        },
    )
}

fn list(owner: &Owner, name: Option<&str>) -> SavedBots {
    let entries = name.into_iter().map(|name|json!({"id":"bot","workspace":"bots","project":"project","session":"chat","name":name,"archived":false})).collect::<Vec<_>>();
    serde_json::from_value(json!({"server":owner.server,"installation":owner.instance,"name":"Computer","entries":entries})).unwrap()
}

fn keys() -> MachineAccess {
    MachineAccess {
        verified_keys: [
            ("device".into(), "first".into()),
            ("other".into(), "second".into()),
        ]
        .into(),
        ..Default::default()
    }
}

fn access<'a>(trusted: &'a MachineAccess, connected: &'a [&'a Owner]) -> BotAccess<'a> {
    BotAccess {
        account: Some("current"),
        access: Some(trusted),
        connected,
        sandboxes: &[],
    }
}

#[test]
fn a_verified_peer_survives_disconnection_and_restart_until_a_successful_empty_refresh() {
    let home = owner("local", Route::Development);
    let remote = peer("device");
    let trusted = keys();
    let connected = [&home, &remote];
    let live = access(&trusted, &connected);
    let mut saved = BotLists::default();
    let original = list(&remote, Some("One"));
    assert!(saved.replace(&remote, &original, &live));
    assert!(!saved.replace(&remote, &original, &live));
    let data = serde_json::to_vec(&saved).unwrap();
    let mut reloaded: BotLists = serde_json::from_slice(&data).unwrap();
    let offline = [&home];
    let present = access(&trusted, &offline);
    assert!(reloaded.for_desk(&home, &present) == [original]);
    let empty = list(&remote, None);
    assert!(!reloaded.replace(&remote, &empty, &present));
    assert!(reloaded.replace(&remote, &empty, &live));
    assert!(reloaded.for_desk(&home, &present).is_empty());
    assert!(!reloaded.replace(&remote, &empty, &live));
}

#[test]
fn a_changed_key_or_account_cannot_restore_a_disconnected_machine() {
    let mut saved = BotLists::default();
    let home = owner("local", Route::Development);
    let remote = peer("device");
    let mut trusted = keys();
    assert!(saved.replace(
        &remote,
        &list(&remote, Some("Bot")),
        &access(&trusted, &[&home, &remote])
    ));
    for account in [None, Some("different")] {
        assert!(
            saved
                .for_desk(
                    &home,
                    &BotAccess {
                        account,
                        ..access(&trusted, &[&home])
                    }
                )
                .is_empty()
        );
    }
    trusted.changed_keys.insert("device".into());
    assert!(
        saved
            .for_desk(&home, &access(&trusted, &[&home]))
            .is_empty()
    );
    trusted.changed_keys.clear();
    trusted
        .verified_keys
        .insert("device".into(), "replacement".into());
    assert!(
        saved
            .for_desk(&home, &access(&trusted, &[&home]))
            .is_empty()
    );
    trusted.verified_keys.clear();
    assert!(
        saved
            .for_desk(&home, &access(&trusted, &[&home]))
            .is_empty()
    );
}

#[test]
fn local_and_relayed_installations_cannot_be_substituted_by_alias_or_server_id() {
    let mut saved = BotLists::default();
    let home = owner("local", Route::Development);
    let remote = peer("device");
    let trusted = keys();
    let bot = list(&remote, Some("Original"));
    let live = [&home, &remote];
    assert!(saved.replace(&remote, &bot, &access(&trusted, &live)));
    assert!(!saved.replace(&home, &bot, &access(&trusted, &live)));
    for conflict in [
        Owner {
            instance: Some("changed".into()),
            ..remote.clone()
        },
        Owner {
            server: "replacement".into(),
            ..remote.clone()
        },
        Owner {
            server: "STUDIO".into(),
            ..peer("other")
        },
    ] {
        assert!(
            saved
                .for_desk(&home, &access(&trusted, &[&home, &conflict]))
                .is_empty()
        );
    }
    assert!(saved.replace(
        &peer("other"),
        &list(&peer("other"), Some("Other")),
        &access(&trusted, &[&home, &peer("other")])
    ));
    assert!(
        saved
            .for_desk(&home, &access(&trusted, &[&home]))
            .is_empty()
    );
}

#[test]
fn a_new_installation_permanently_retires_the_previous_list_even_if_refresh_fails() {
    let remote = peer("device");
    let home = owner("local", Route::Development);
    let mut selection = BotLists::default();
    let trusted = keys();
    let active = [&home, &remote];
    let scope = access(&trusted, &active);
    assert!(selection.replace(&remote, &list(&remote, Some("Old")), &scope));
    assert!(!selection.forget_replaced(&remote));
    let replacement = Owner {
        instance: Some("new".into()),
        ..remote.clone()
    };
    assert!(selection.forget_replaced(&replacement));
    assert!(
        selection
            .for_desk(&home, &access(&trusted, &[&home]))
            .is_empty()
    );
}

#[test]
fn sign_out_and_forget_clear_only_the_corresponding_lists() {
    let mut selection = Selections::default();
    let home = owner("local", Route::Development);
    let remote = peer("device");
    let direct = owner("studio", Route::Direct("https://server.invalid".into()));
    let trusted = keys();
    let active = [&home, &remote];
    let scope = access(&trusted, &active);
    let saved = &mut selection.bot_lists_v1;
    assert!(saved.replace(&direct, &list(&direct, Some("Direct")), &scope));
    assert!(saved.replace(&remote, &list(&remote, Some("Cloud")), &scope));
    assert!(saved.replace(&home, &list(&home, Some("Local")), &scope));
    assert_eq!(saved.for_desk(&direct, &scope).len(), 1);
    assert_eq!(saved.for_desk(&home, &scope).len(), 2);
    let other = owner("studio", Route::Direct("https://other.invalid".into()));
    assert!(saved.for_desk(&other, &scope).is_empty());
    selection.signed_out();
    assert_eq!(selection.bot_lists_v1.for_desk(&home, &scope).len(), 1);
    assert_eq!(selection.bot_lists_v1.for_desk(&direct, &scope).len(), 1);
    selection.forget_direct("https://server.invalid");
    assert!(selection.bot_lists_v1.for_desk(&direct, &scope).is_empty());
    assert_eq!(selection.bot_lists_v1.for_desk(&home, &scope).len(), 1);
}

#[test]
fn damaged_names_never_prevent_other_profile_preferences_from_loading() {
    let saved: Selections = serde_json::from_value(
        json!({"fleet":{"mode":"chat"},"bot_lists_v1":[{"server":"broken"}]}),
    )
    .unwrap();
    assert!(saved.bot_lists_v1.0.is_empty());
    assert_eq!(
        saved.get(None).unwrap().mode,
        Some(super::super::Mode::Bots)
    );
}

#[test]
fn only_a_verified_disconnected_peer_can_offer_a_bot_connection() {
    let mut trusted = keys();
    let peer = peer("device");
    let home = owner("local", Route::Development);
    let away = [&home];
    let here = [&home, &peer];
    assert!(access(&trusted, &away).connection(&peer).is_none());
    trusted.connectable.insert("device".into());
    let offered = access(&trusted, &away).connection(&peer).unwrap();
    assert_eq!(offered.device, "device");
    assert_eq!(offered.account, "current");
    assert_eq!(offered.verified_key, "first");
    assert!(access(&trusted, &here).connection(&peer).is_none());
    assert!(access(&trusted, &here).connection(&home).is_none());
    trusted.sandboxes.insert(
        "device".into(),
        desktop_account::SandboxDevice {
            provider: "apple-container".into(),
            owner_device_id: "local".into(),
        },
    );
    assert!(access(&trusted, &away).connection(&peer).is_none());
    trusted.sandboxes.clear();
    trusted.changed_keys.insert("device".into());
    assert!(access(&trusted, &away).connection(&peer).is_none());
}
