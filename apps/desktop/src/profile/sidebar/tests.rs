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
fn runner_drafts_follow_the_verified_account_and_sandbox_across_device_replacements() {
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
    assert_ne!(original.state_key(), replacement.state_key());
    assert_ne!(
        original.draft_key(),
        runner("bob", "box", "old").draft_key()
    );
    assert_ne!(
        original.draft_key(),
        runner("alice", "other", "old").draft_key()
    );
    assert_ne!(original.draft_key(), "old");
    assert_eq!(owner().draft_key(), "server");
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
    }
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
        features: vec![],
    };

    let relay = |account: &str, device: &str| Route::Relay {
        account: account.into(),
        device: device.into(),
    };
    let saved = Owner::new(&machine, relay("account-1", "peer"));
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
    let mut other = a.clone();
    other.route = Route::Direct("https://two.test".into());
    assert!(other.server_state(&prefs).selected.is_none());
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
        .remember(Mode::Code, Some(draft()), None);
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
    assert_eq!(selections.get(None).unwrap().code, Some(draft()));
    assert_eq!(selections.get(Some("one")).unwrap().chat, Some(bot()));
    selections.forget_direct("one");
    assert!(selections.get(Some("one")).is_none());
    assert_eq!(selections.get(Some("two")).unwrap().code, Some(draft()));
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
