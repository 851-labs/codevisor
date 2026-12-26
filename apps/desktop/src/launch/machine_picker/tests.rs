use super::{Action, Choice, Event, Results, Target, results::Move};
use desktop_icons::{Symbol, sandbox_vendor};
use desktop_machines::{ChatAvailability, ChatMachine, ChatMachines, SandboxProfile};
use gpui_kit_assets::IconName;

fn machine(id: &str) -> ChatMachine {
    ChatMachine {
        id: id.into(),
        name: id.into(),
        is_current: false,
        online: true,
        device_id: None,
        icon: None,
        connection_id: None,
        features: vec![],
        capabilities: vec![],
        availability: ChatAvailability::Available,
    }
}

fn profile(id: &str) -> SandboxProfile {
    SandboxProfile {
        id: id.into(),
        name: id.into(),
        provider: "tart".into(),
        machine_noun: "VM".into(),
        account_id: None,
        account_name: None,
        host_machine_id: None,
        host_name: None,
        capability: None,
        runs_in_cloud: false,
        waits_for_send: false,
        availability: ChatAvailability::Available,
    }
}

fn catalog(machines: Vec<ChatMachine>, profiles: Vec<SandboxProfile>) -> ChatMachines {
    let mut catalog = ChatMachines::default();
    catalog.machines = machines;
    catalog.profiles = profiles;
    catalog
}

fn choose(results: &Results) -> Option<Action> {
    results.action(results.active.as_ref()?)
}

#[test]
fn trigger_uses_the_selected_kind_even_when_the_ids_match() {
    let mut host = machine("shared");
    host.name = "Studio".into();
    host.icon = Some("macstudio".into());
    let mut sandbox = profile("shared");
    sandbox.name = "Clean build".into();
    let list = catalog(vec![host], vec![sandbox]);
    let host = Choice::Machine("shared".into());
    let sandbox = Choice::Sandbox("shared".into());
    assert_eq!(
        host.chip(&list),
        ("Studio", Symbol::System("macstudio", IconName::HardDrive))
    );
    assert_eq!(sandbox.chip(&list), ("Clean build", sandbox_vendor("tart")));
    let rows = super::choices::Item::catalog(list.clone());
    assert_eq!(rows[0].symbol, host.chip(&list).1);
    assert_eq!(rows[1].symbol, sandbox.chip(&list).1);
    assert_eq!(sandbox.chip(&ChatMachines::default()).0, "Sandbox");
}

#[test]
fn favorites_share_one_order_and_keep_machine_and_sandbox_ids_distinct() {
    let mut results = Results::default();
    let list = catalog(
        vec![machine("desk"), machine("shared")],
        vec![profile("shared"), profile("other")],
    );
    let sandbox = Choice::Sandbox("shared".into());
    let machine = Choice::Machine("shared".into());
    results.refresh(
        list,
        false,
        &["sandbox:shared".into(), "missing".into(), "desk".into()],
    );
    assert_eq!(results.item(0).unwrap().choice, sandbox);
    assert_eq!(results.item(1).unwrap().name, "desk");
    assert_eq!(results.item(2).unwrap().choice, machine);
    let dividers = (0..results.len())
        .filter(|&i| results.divider_before(i))
        .collect::<Vec<_>>();
    assert_eq!(dividers, [2, 3]);

    results.navigate(Move::Down);
    results.tab(false);
    assert_eq!(
        choose(&results),
        Some(Action::Toggle("sandbox:shared".into()))
    );
    results.favorites(&["desk".into()]);
    assert_eq!(results.active_index(), Some(2));
    results.tab(true);
    assert_eq!(choose(&results), Some(Action::Emit(Event::Choose(sandbox))));
    results.navigate(Move::Up);
    assert_eq!(choose(&results), Some(Action::Emit(Event::Choose(machine))));
    results.tab(false);
    assert_eq!(choose(&results), Some(Action::Toggle("shared".into())));
}

#[test]
fn online_remote_devices_can_request_connection_but_disabled_machines_are_skipped() {
    let remote = ChatMachine {
        device_id: Some("peer".into()),
        availability: ChatAvailability::Unavailable("Not connected".into()),
        ..machine("remote")
    };
    let mut results = Results::default();
    let machines = vec![
        ChatMachine {
            online: false,
            id: "offline".into(),
            ..remote.clone()
        },
        ChatMachine {
            device_id: None,
            id: "unknown".into(),
            ..remote.clone()
        },
        ChatMachine {
            availability: ChatAvailability::Checking,
            id: "checking".into(),
            ..remote.clone()
        },
        remote,
    ];
    results.refresh(catalog(machines, vec![]), false, &[]);
    assert!(choose(&results).is_none());
    for id in ["offline", "unknown", "checking"] {
        let choice = Choice::Machine(id.into());
        assert_eq!(results.action(&Target::Row(choice.clone())), None);
        assert_eq!(results.action(&Target::Star(choice)), None);
    }
    results.navigate(Move::First);
    assert_eq!(results.item(3).unwrap().help(), "Connect to remote");
    assert_eq!(
        choose(&results),
        Some(Action::Emit(Event::Choose(Choice::Machine(
            "remote".into()
        ))))
    );
    results.navigate(Move::Up);
    assert_eq!(results.active_index(), Some(3));
    results.navigate(Move::Down);
    assert_eq!(choose(&results), Some(Action::Emit(Event::ManageMachines)));

    let remote = Target::Row(Choice::Machine("remote".into()));
    results.hover(remote.clone(), true);
    let disconnected = ChatMachine {
        online: false,
        ..machine("remote")
    };
    results.refresh(catalog(vec![disconnected], vec![]), false, &[]);
    assert_eq!(results.action(&remote), None);
    assert_eq!(choose(&results), None);
}

#[test]
fn refreshing_profiles_show_checking_without_losing_machine_or_favorite_selection() {
    let mut results = Results::default();
    let list = catalog(vec![machine("mac")], vec![profile("vm")]);
    results.refresh(list.clone(), false, &["sandbox:vm".into()]);
    results.navigate(Move::First);
    let target = Some(Action::Emit(Event::Choose(Choice::Sandbox("vm".into()))));
    assert_eq!(choose(&results), target);
    results.refresh(list.clone(), true, &["sandbox:vm".into()]);
    assert_eq!(
        results.item(0).unwrap().help(),
        "Checking whether vm can start"
    );
    assert_eq!(results.item(1).unwrap().help(), "Run this chat on mac");
    assert_eq!(choose(&results), target);
    results.refresh(list, false, &["sandbox:vm".into()]);
    assert_eq!(
        results.item(0).unwrap().help(),
        "Start a new sandbox from this profile"
    );
    assert_eq!(choose(&results), target);
}

#[test]
fn removing_the_last_profile_retires_its_keyboard_and_favorite_targets() {
    let mut results = Results::default();
    let choice = Choice::Sandbox("temp".into());
    results.refresh(
        catalog(vec![machine("mac")], vec![profile("temp")]),
        false,
        &[],
    );
    results.search("temp");
    assert_eq!(
        choose(&results),
        Some(Action::Emit(Event::Choose(choice.clone())))
    );
    results.refresh(catalog(vec![machine("mac")], vec![]), false, &[]);
    assert_eq!(results.len(), 0);
    assert_eq!(results.action(&Target::Row(choice.clone())), None);
    assert_eq!(results.action(&Target::Star(choice)), None);
    results.search("");
    assert_eq!(results.item(0).unwrap().name, "mac");
}

#[test]
fn sandbox_profiles_report_capacity_and_checks_without_blocking_selection() {
    for (availability, help) in [
        (
            ChatAvailability::Available,
            "Start a new sandbox from this profile",
        ),
        (
            ChatAvailability::Checking,
            "Checking whether Build can start",
        ),
        (
            ChatAvailability::Full("At capacity".into()),
            "Build is full. At capacity.",
        ),
        (
            ChatAvailability::Unavailable("Host offline".into()),
            "Host offline",
        ),
    ] {
        let profile = SandboxProfile {
            name: "Build".into(),
            availability,
            ..profile("vm")
        };
        let mut results = Results::default();
        results.refresh(catalog(vec![], vec![profile]), false, &[]);
        results.navigate(Move::Down);
        assert_eq!(results.item(0).unwrap().help(), help);
        assert_eq!(
            choose(&results),
            Some(Action::Emit(Event::Choose(Choice::Sandbox("vm".into()))))
        );
    }
}

#[test]
fn search_matches_section_and_name_and_keeps_both_settings_actions_reachable() {
    let mut results = Results::default();
    let list = catalog(
        vec![machine("Café")],
        vec![profile("Cafe\u{301} Studio"), profile("Other")],
    );
    results.refresh(list, false, &[]);
    results.search("  CAFE   SANDBOX  ");
    assert_eq!(results.len(), 1);
    assert!(!results.divider_before(0));
    assert_eq!(
        choose(&results),
        Some(Action::Emit(Event::Choose(Choice::Sandbox(
            "Cafe\u{301} Studio".into()
        ))))
    );
    results.search("cafe machine");
    let first = Target::Row(Choice::Machine("Café".into()));
    results.hover(first.clone(), false);
    assert_eq!(results.active.as_ref(), Some(&first));

    results.search("missing");
    assert_eq!(results.len(), 0);
    assert_eq!(choose(&results), Some(Action::Emit(Event::ManageMachines)));
    results.navigate(Move::Last);
    results.navigate(Move::Down);
    assert_eq!(choose(&results), Some(Action::Emit(Event::ManageSandboxes)));
    results.search("");
    assert_eq!(choose(&results), None);
    results.hover(first.clone(), true);
    results.hover(first, false);
    assert_eq!(choose(&results), None);
}

#[test]
fn refresh_keeps_the_highlight_by_identity_and_rejects_stale_actions() {
    let mut results = Results::default();
    results.refresh(ChatMachines::default(), true, &[]);
    results.search("box");
    assert_eq!(choose(&results), None);
    results.refresh(
        catalog(vec![machine("box 1"), machine("box 2")], vec![]),
        false,
        &[],
    );
    assert_eq!(results.active_index(), Some(0));
    results.navigate(Move::Down);
    let highlighted = results.active.clone().unwrap();
    results.refresh(
        catalog(
            vec![machine("box 2"), machine("other"), machine("box 1")],
            vec![],
        ),
        false,
        &[],
    );
    assert_eq!(results.len(), 2);
    assert_eq!(results.active_index(), Some(0));
    assert_eq!(
        choose(&results),
        Some(Action::Emit(Event::Choose(Choice::Machine("box 2".into()))))
    );

    results.refresh(
        catalog(vec![machine("box 1")], vec![profile("box 2")]),
        false,
        &[],
    );
    assert_eq!(results.action(&highlighted), None);
    assert_eq!(
        choose(&results),
        Some(Action::Emit(Event::Choose(Choice::Machine("box 1".into()))))
    );
    results.search("box 2");
    assert_eq!(
        results.action(&Target::Row(Choice::Machine("box 1".into()))),
        None
    );
}

#[test]
fn progressive_profiles_keep_the_first_machine_ready_during_a_slower_check() {
    let mut results = Results::default();
    let mut slow = profile("slow");
    slow.availability = ChatAvailability::Checking;
    let mut offline = profile("offline");
    offline.availability = ChatAvailability::Unavailable("Its Mac is offline".into());
    let list = catalog(vec![machine("mac")], vec![profile("vm"), slow, offline]);
    results.search("vm");
    results.refresh(list, true, &[]);
    assert_eq!(results.len(), 1);
    assert_eq!(
        results.item(0).unwrap().help(),
        "Start a new sandbox from this profile"
    );
    assert_eq!(
        choose(&results),
        Some(Action::Emit(Event::Choose(Choice::Sandbox("vm".into()))))
    );
    results.search("slow");
    assert_eq!(
        results.item(0).unwrap().help(),
        "Checking whether slow can start"
    );
    results.search("offline");
    assert!(results.item(0).unwrap().help().contains("offline"));
}

#[test]
fn progressive_profiles_preserve_an_explicit_management_shortcut() {
    for action in [Target::ManageMachines, Target::ManageSandboxes] {
        let mut results = Results::default();
        results.search("studio");
        results.navigate(if action == Target::ManageMachines {
            Move::First
        } else {
            Move::Last
        });
        let mut profile = profile("Studio");
        profile.availability = ChatAvailability::Checking;
        results.refresh(catalog(vec![], vec![profile]), true, &[]);
        assert_eq!(results.active, Some(action));
        assert_eq!(results.len(), 1);
    }
}

#[test]
fn progressive_profiles_known_local_answer_survives_slow_peer_discovery() {
    let mut results = Results::default();
    let mut peer = machine("slow");
    peer.availability = ChatAvailability::Checking;
    results.refresh(
        catalog(vec![machine("mac"), peer], vec![profile("vm")]),
        true,
        &[],
    );
    results.search("vm");
    assert_eq!(
        results.item(0).unwrap().help(),
        "Start a new sandbox from this profile"
    );
    results.search("slow");
    assert_eq!(results.item(0).unwrap().help(), "Checking slow");
    assert!(choose(&results).is_none());
}
