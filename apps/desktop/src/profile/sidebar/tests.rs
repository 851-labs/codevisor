mod panels;

use super::*;
use serde_json::{Value, json};

fn owner() -> Owner {
    Owner {
        server: "server".into(),
        instance: Some("installation".into()),
        runner: None,
        route: Route::Development,
    }
}

#[test]
fn runner_drafts_and_launch_storage_follow_the_verified_account_and_sandbox_across_devices() {
    let runner = |account: &str, sandbox: &str, device: &str| Owner {
        server: device.into(),
        instance: None,
        runner: Some(sandbox.into()),
        route: Route::Relay {
            account: account.into(),
            device: device.into(),
        },
    };
    let original = runner("alice", "box", "old");
    let replacement = runner("alice", "box", "new");
    assert_eq!(original.draft_key(), replacement.draft_key());
    assert_eq!(original.pending_scope(), original.draft_key());
    assert_eq!(original.pending_scope(), replacement.pending_scope());
    assert_ne!(original, replacement);
    assert_ne!(original.state_key(), replacement.state_key());
    assert_eq!(
        original.installation_key(),
        runner("alice", "box", "old").installation_key()
    );
    assert_ne!(original.installation_key(), replacement.installation_key());
    for other in [runner("bob", "box", "old"), runner("alice", "other", "old")] {
        assert_ne!(original.draft_key(), other.draft_key());
        assert_ne!(original.installation_key(), other.installation_key());
        assert_ne!(original.pending_scope(), other.pending_scope());
    }
    assert_ne!(original.draft_key(), "old");
    assert_eq!(owner().draft_key(), "server");
}

#[test]
fn editor_and_browser_data_are_bound_to_one_installation_and_route() {
    let saved = owner().installation_key();
    assert_eq!(saved, owner().installation_key());
    assert_ne!(saved, owner().draft_key());
    assert_ne!(saved, owner().state_key());
    let mut current = owner();
    current.instance = Some("replacement".into());
    assert_ne!(saved, current.installation_key());
    current = owner();
    current.route = Route::Direct("https://machine.example".into());
    let direct = current.installation_key();
    assert_ne!(saved, direct);
    current.route = Route::Direct("https://other.example".into());
    assert_ne!(direct, current.installation_key());
    current.instance = None;
    assert_ne!(current.installation_key(), current.installation_key());
}

fn bot() -> Bot {
    Bot {
        owner: owner(),
        id: "bot-one".into(),
    }
}

fn draft() -> Code {
    Code {
        owner: owner(),
        workspace: None,
        launch: None,
    }
}

fn pending(owner: Owner, id: u128) -> Code {
    Code {
        owner,
        workspace: None,
        launch: Some(Uuid::from_u128(id)),
    }
}

#[test]
fn legacy_home_and_workspace_chat_load_without_inventing_a_launch() {
    let home =
        json!({"owner": {"server":"server","instance":"installation","route":"development"}});
    let workspace = json!({
        "owner": home["owner"],
        "workspace": {
            "id":"parent","project":"project","archived":false,
            "chat":{"session":"selected","owner":home["owner"]}
        }
    });
    let loaded: Code = serde_json::from_value(home).unwrap();
    assert_eq!(loaded, draft());
    let loaded: Code = serde_json::from_value(workspace.clone()).unwrap();
    assert_eq!(loaded.launch, None);
    let saved = loaded.workspace.as_ref().unwrap();
    assert_eq!(saved.id, "parent");
    assert_eq!(saved.chat.as_ref().unwrap().session, "selected");
    assert_eq!(serde_json::to_value(loaded).unwrap(), workspace);
}

#[test]
fn switching_launches_and_reopening_bots_preserves_the_last_choice_in_each_mode() {
    let mut memory = Memory::default();
    assert!(memory.remember(Mode::Code, Some(pending(owner(), 1)), None));
    assert!(memory.remember(Mode::Code, Some(pending(owner(), 2)), None));
    assert!(!memory.remember(Mode::Code, Some(pending(owner(), 2)), None));
    assert!(memory.remember(Mode::Bots, None, Some(bot())));

    let wire = serde_json::to_value(memory).unwrap();
    assert_eq!(
        wire["code"]["launch"],
        "00000000-0000-0000-0000-000000000002"
    );
    assert!(wire["code"].get("workspace").is_none());
    let mut restored: Memory = serde_json::from_value(wire).unwrap();
    assert_eq!(restored.mode, Some(Mode::Bots));
    assert!(restored.remember(Mode::Code, None, None));
    assert_eq!(restored.code, Some(pending(owner(), 2)));
    assert!(restored.remember(Mode::Code, Some(draft()), None));
    assert_eq!(restored.chat, Some(bot()));
    assert!(
        serde_json::to_value(restored).unwrap()["code"]
            .get("launch")
            .is_none()
    );
}

#[test]
fn a_malformed_launch_does_not_discard_the_active_bot() {
    let loaded: Memory = serde_json::from_value(json!({
        "mode":"chat","chat":bot(),"code":{"owner":owner(),"launch":"bad-id"}
    }))
    .unwrap();
    assert_eq!(loaded.mode, Some(Mode::Bots));
    assert_eq!(loaded.chat, Some(bot()));
    assert_eq!(loaded.code, None);
}

#[test]
fn switches_change_mode_without_erasing_inactive_or_temporarily_empty_lists() {
    let mut memory = Memory::default();
    assert!(memory.remember(Mode::Code, Some(draft()), None));
    assert!(memory.remember(Mode::Bots, None, Some(bot())));
    assert!(!memory.remember(Mode::Bots, None, None));
    let wire = serde_json::to_value(memory).unwrap();
    assert_eq!(wire["mode"], "chat");
    assert!(wire["code"].get("workspace").is_none());
    let mut loaded: Memory = serde_json::from_value(wire).unwrap();
    assert!(loaded.remember(Mode::Code, None, None));
    assert!(!loaded.remember(Mode::Code, Some(draft()), None));
    assert_eq!(loaded.chat, Some(bot()));
    assert_eq!(loaded.code, Some(draft()));
}

#[test]
fn an_unknown_mode_and_damaged_bot_record_do_not_discard_code_or_other_preferences() {
    let data = json!({"welcomed":true,"sidebar":{"fleet":{
        "mode":"legacy","chat":{"unknown":true},"code":draft()
    }}});
    let loaded: crate::profile::Preferences = serde_json::from_value(data).unwrap();
    assert!(loaded.welcomed);
    let memory = loaded.sidebar.get(None).unwrap();
    assert_eq!(memory.mode, None);
    assert_eq!(memory.chat, None);
    assert_eq!(memory.code, Some(draft()));
    let malformed = json!({"welcomed":true,"sidebar":[true]});
    let loaded: crate::profile::Preferences = serde_json::from_value(malformed).unwrap();
    assert!(loaded.welcomed);
    assert_eq!(loaded.sidebar.get(None), Some(&Memory::default()));
    assert_eq!(
        serde_json::to_value(Memory::default()).unwrap(),
        Value::Object(Default::default())
    );
}

#[test]
fn direct_connections_do_not_share_destinations_with_each_other_or_the_approved_fleet() {
    let mut choices = Selections::default();
    choices.edit(None).remember(Mode::Bots, None, Some(bot()));
    choices
        .edit(Some("server"))
        .remember(Mode::Code, Some(draft()), None);
    let loaded: Selections =
        serde_json::from_str(&serde_json::to_string(&choices).unwrap()).unwrap();
    assert_eq!(loaded.get(None).unwrap().mode, Some(Mode::Bots));
    assert_eq!(loaded.get(Some("server")).unwrap().chat, None);
    assert!(loaded.get(Some("other")).is_none());
}

#[test]
fn a_server_id_without_matching_installation_and_device_cannot_restore_another_machines_selection()
{
    let mut machine = Machine {
        id: "server".into(),
        machine_id: Some("installation".into()),
        name: String::new(),
        platform: String::new(),
        version: String::new(),
        icon: None,
        features: vec![],
    };

    let relay = |account: &str, device: &str| Route::Relay {
        account: account.into(),
        device: device.into(),
    };
    let saved = Owner::new(&machine, relay("account-1", "peer"));
    assert_eq!(saved.pending_scope(), saved.state_key());
    assert_ne!(saved.pending_scope(), owner().pending_scope());
    assert_ne!(owner(), saved);
    assert_eq!(saved, Owner::new(&machine, relay("account-1", "peer")));
    assert_ne!(
        saved,
        Owner::new(&machine, relay("account-1", "replacement"))
    );
    assert_ne!(saved, Owner::new(&machine, relay("account-2", "peer")));
    assert_ne!(
        Owner::new(&machine, Route::Direct("https://one.test".into())),
        Owner::new(&machine, Route::Direct("https://two.test".into()))
    );
    machine.machine_id = None;
    assert_ne!(saved, Owner::new(&machine, relay("account-1", "peer")));
    machine.machine_id = Some("replacement".into());
    assert_ne!(owner(), Owner::new(&machine, Route::Development));
}

#[test]
fn layouts_restore_only_from_the_exact_connection_and_server_identity() {
    let mut prefs = crate::profile::Preferences::default();
    let mut a = owner();
    a.route = Route::Direct("https://one.test".into());
    prefs.servers.entry(a.state_key()).or_default().selected = Some("active".into());
    assert_eq!(a.server_state(&prefs).selected.as_deref(), Some("active"));
    let mut next = a.clone();
    next.instance = Some("replacement".into());
    assert!(next.server_state(&prefs).selected.is_none());
    assert_eq!(a.pending_scope(), a.state_key());
    assert_ne!(next.pending_scope(), a.pending_scope());
    let mut other = a.clone();
    other.route = Route::Direct("https://two.test".into());
    assert!(other.server_state(&prefs).selected.is_none());
    assert_ne!(other.pending_scope(), a.pending_scope());
    prefs.servers.entry("server".into()).or_default().selected = Some("legacy".into());
    assert!(!other.adopt_legacy(&mut prefs));
    assert!(owner().adopt_legacy(&mut prefs));
    assert!(!prefs.servers.contains_key("server"));
    assert_eq!(
        owner().server_state(&prefs).selected.as_deref(),
        Some("legacy")
    );
    assert!(other.server_state(&prefs).selected.is_none());
    prefs
        .sidebar
        .edit(None)
        .remember(Mode::Code, Some(draft()), None);
    assert_eq!(
        owner().server_state(&prefs).selected.as_deref(),
        Some("legacy")
    );
    assert!(!owner().adopt_legacy(&mut prefs));
    other.route = Route::Relay {
        account: "user".into(),
        device: "peer".into(),
    };
    assert!(other.server_state(&prefs).selected.is_none());
}

#[test]
fn signing_out_clears_only_relay_destinations_and_forgetting_clears_only_one_origin() {
    let mut remote = bot();
    remote.owner.route = Route::Relay {
        account: "account".into(),
        device: "peer".into(),
    };
    let mut selections = Selections::default();
    selections
        .edit(None)
        .remember(Mode::Code, Some(pending(owner(), 1)), None);
    selections
        .edit(None)
        .remember(Mode::Bots, None, Some(remote));
    selections
        .edit(Some("one"))
        .remember(Mode::Bots, None, Some(bot()));
    selections
        .edit(Some("two"))
        .remember(Mode::Code, Some(draft()), None);
    selections.signed_out();
    assert!(selections.get(None).unwrap().chat.is_none());
    assert_eq!(
        selections.get(None).unwrap().code,
        Some(pending(owner(), 1))
    );
    assert_eq!(selections.get(Some("one")).unwrap().chat, Some(bot()));
    selections.forget_direct("one");
    assert!(selections.get(Some("one")).is_none());
    assert_eq!(selections.get(Some("two")).unwrap().code, Some(draft()));
}

#[test]
fn relay_launches_are_forgotten_on_sign_out_and_direct_launches_only_on_forgetting_their_origin() {
    let relay = Owner {
        route: Route::Relay {
            account: "account".into(),
            device: "peer".into(),
        },
        ..owner()
    };
    let direct = |origin: &str| Owner {
        route: Route::Direct(origin.into()),
        ..owner()
    };
    let one = "https://one.test";
    let two = "https://two.test";
    let mut selections = Selections::default();
    selections
        .edit(None)
        .remember(Mode::Bots, None, Some(bot()));
    for code in [
        pending(relay.clone(), 1),
        pending(direct(one), 2),
        pending(direct(two), 3),
    ] {
        selections
            .edit(code.owner.direct_origin())
            .remember(Mode::Code, Some(code), None);
    }

    let mut loaded: Selections =
        serde_json::from_value(serde_json::to_value(selections).unwrap()).unwrap();
    assert_eq!(loaded.get(None).unwrap().code, Some(pending(relay, 1)));
    loaded.signed_out();
    assert_eq!(loaded.get(None).unwrap().code, None);
    assert_eq!(loaded.get(None).unwrap().chat, Some(bot()));
    assert_eq!(
        loaded.get(Some(one)).unwrap().code,
        Some(pending(direct(one), 2))
    );
    loaded.forget_direct(one);
    assert!(loaded.get(Some(one)).is_none());
    assert_eq!(
        loaded.get(Some(two)).unwrap().code,
        Some(pending(direct(two), 3))
    );
}

#[test]
fn migration_requires_a_previously_bound_direct_server_and_runs_once() {
    let mut prefs = crate::profile::Preferences::default();
    let origin = "https://one.test";
    let mut direct = owner();
    direct.route = Route::Direct(origin.into());
    prefs
        .servers
        .entry(direct.server.clone())
        .or_default()
        .selected = Some("legacy".into());
    assert!(!direct.adopt_legacy(&mut prefs));
    prefs.remembered.insert(
        origin.into(),
        crate::profile::SavedServer {
            preview_id: None,
            name: String::new(),
            machine_id: direct.server.clone(),
            instance_id: None,
            needs_token: false,
        },
    );
    assert!(!direct.adopt_legacy(&mut prefs));
    prefs.remembered.get_mut(origin).unwrap().instance_id = Some("other".into());
    assert!(!direct.adopt_legacy(&mut prefs));
    prefs
        .remembered
        .get_mut(origin)
        .unwrap()
        .instance_id
        .clone_from(&direct.instance);
    assert!(direct.adopt_legacy(&mut prefs));
    assert!(!direct.adopt_legacy(&mut prefs));
    assert!(!owner().adopt_legacy(&mut prefs));
    prefs
        .sidebar
        .edit(Some(origin))
        .remember(Mode::Code, None, None);
    let loaded = serde_json::from_slice(&serde_json::to_vec(&prefs).unwrap()).unwrap();
    assert_eq!(
        direct.server_state(&loaded).selected.as_deref(),
        Some("legacy")
    );
}

#[test]
fn signing_out_removes_the_guest_reference_but_keeps_the_local_parent() {
    let mut selection = draft();
    let mut guest = owner();
    guest.route = Route::Relay {
        account: "a".into(),
        device: "b".into(),
    };
    selection.workspace = Some(Workspace {
        archived: false,
        project: "project".into(),
        id: "parent".into(),
        chat: Some(Chat {
            session: "chat".into(),
            owner: guest,
        }),
    });
    let mut prefs = Selections::default();
    prefs.edit(None).remember(Mode::Code, Some(selection), None);
    prefs.signed_out();
    let parent = prefs.fleet.code.unwrap().workspace.unwrap();
    assert_eq!(parent.id, "parent");
    assert!(parent.chat.is_none());
}

#[test]
fn staged_follow_ups_require_the_exact_launch_installation() {
    let machine = owner();
    let scope = machine.pending_scope();
    let check = |scope: &str| Owner::launch_installation(scope, "server", "installation");
    assert_eq!(check(&scope), Some(machine.installation_key()));
    assert!(Owner::launch_installation(&scope, "other", "installation").is_none());
    assert!(Owner::launch_installation(&scope, "server", "replacement").is_none());
    assert!(check(&format!(" {scope}")).is_none());
    assert!(check("").is_none());
    let mut direct = machine.clone();
    direct.route = Route::Direct("https://example.invalid".into());
    assert_eq!(
        check(&direct.pending_scope()),
        Some(direct.installation_key())
    );
    assert_ne!(check(&scope), check(&direct.pending_scope()));
    direct.instance = None;
    assert!(Owner::launch_installation(&direct.pending_scope(), "server", "").is_none());
    let runner = Owner {
        runner: Some("sandbox".into()),
        ..machine
    };
    assert!(check(&runner.pending_scope()).is_none());
    assert!(check(&runner.state_key()).is_none());
}

#[test]
fn pending_preference_writes_require_the_original_route_and_installation() {
    let mut prefs = crate::profile::Preferences::default();
    let home = owner();
    let slot = prefs.servers.entry(home.state_key()).or_default();
    slot.preference_edits.bind(Uuid::from_u128(1));
    slot.preference_edits
        .record(
            "sidebar.grouping",
            Some(json!("machine")),
            Some(json!("project")),
        )
        .unwrap();
    let serialized = serde_json::to_vec(&prefs).unwrap();
    let mut prefs: crate::profile::Preferences = serde_json::from_slice(&serialized).unwrap();
    assert!(
        home.server_state(&prefs)
            .preference_edits
            .pending("sidebar.grouping")
    );
    let mut other = home.clone();
    other.instance = Some("replacement".into());
    assert!(other.server_state(&prefs).preference_edits.is_empty());
    other = home.clone();
    other.route = Route::Direct("http://127.0.0.1:8001".into());
    assert!(other.server_state(&prefs).preference_edits.is_empty());
    let unqualified = prefs.servers.remove(&home.state_key()).unwrap();
    prefs.servers.insert(home.server.clone(), unqualified);
    assert!(home.adopt_legacy(&mut prefs));
    assert!(home.server_state(&prefs).preference_edits.is_empty());
}
