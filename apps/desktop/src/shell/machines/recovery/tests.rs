use super::*;
use crate::profile::sidebar::Route;
use desktop_core::navigation::Machine;

fn machine() -> Machine {
    Machine {
        id: "server".into(),
        name: "Dev machine".into(),
        machine_id: Some("instance".into()),
        platform: "linux".into(),
        version: "1".into(),
        icon: None,
        features: vec![],
    }
}

fn relay(machine: &Machine, account: &str, device: &str) -> Owner {
    Owner::new(
        machine,
        Route::Relay {
            account: account.into(),
            device: device.into(),
        },
    )
}

#[test]
fn an_interrupted_selection_returns_only_once_and_only_on_its_own_arrival() {
    let selected = relay(&machine(), "account", "primary");
    let peer = relay(
        &Machine {
            id: "other".into(),
            ..machine()
        },
        "account",
        "peer",
    );
    let mut machines = Machines::default();
    machines.recovery.remember(&selected, Some("Linux"));
    machines.recovery.remember(&peer, None);
    assert_eq!(machines.recovery.arrival(&peer, false), Arrival::Background);
    assert_eq!(machines.interrupted_machine(), Some("Linux"));
    let renamed = Machine {
        name: "New name".into(),
        version: "2".into(),
        ..machine()
    };
    assert_eq!(
        machines
            .recovery
            .arrival(&relay(&renamed, "account", "primary"), false),
        Arrival::Resume
    );
    assert_eq!(machines.interrupted_machine(), None);
    assert_eq!(
        machines.recovery.arrival(&selected, false),
        Arrival::Background
    );
}

#[test]
fn leaving_the_connection_screen_preserves_identity_checks_without_stealing_focus() {
    let selected = relay(&machine(), "account", "device");
    let mut machines = Machines::default();
    machines.recovery.remember(&selected, Some("Linux"));
    machines.cancel_return();
    assert_eq!(machines.interrupted_machine(), None);
    assert_eq!(
        machines.recovery.arrival(&selected, false),
        Arrival::Background
    );

    machines.recovery.remember(&selected, Some("Linux"));
    machines.cancel_return();
    let changed = Machine {
        machine_id: Some("replacement".into()),
        ..machine()
    };
    assert_eq!(
        machines
            .recovery
            .arrival(&relay(&changed, "account", "device"), false),
        Arrival::Reject
    );
}

#[test]
fn automatic_reconnects_reject_changed_owners_even_when_the_device_key_is_still_approved() {
    let selected = relay(&machine(), "account", "device");
    for changed in [
        relay(&machine(), "other", "device"),
        relay(
            &Machine {
                id: "replacement".into(),
                ..machine()
            },
            "account",
            "device",
        ),
        relay(
            &Machine {
                machine_id: Some("different".into()),
                ..machine()
            },
            "account",
            "device",
        ),
        relay(
            &Machine {
                machine_id: None,
                ..machine()
            },
            "account",
            "device",
        ),
    ] {
        for title in [None, Some("Linux")] {
            let mut machines = Machines::default();
            machines.recovery.remember(&selected, title);
            assert_eq!(machines.recovery.arrival(&changed, false), Arrival::Reject);
            assert_eq!(machines.interrupted_machine(), None);
        }
    }
}

#[test]
fn a_revoked_approval_or_manual_connection_never_restores_the_interrupted_workspace() {
    let selected = relay(&machine(), "account", "device");
    let mut machines = Machines::default();
    machines.recovery.remember(&selected, Some("Linux"));
    assert!(!machines.recovery.forget("other"));
    assert!(machines.recovery.forget("device"));
    assert_eq!(
        machines.recovery.arrival(&selected, false),
        Arrival::Background
    );
    machines.recovery.remember(&selected, Some("Linux"));
    assert_eq!(
        machines.recovery.arrival(&selected, true),
        Arrival::Background
    );
    assert_eq!(machines.interrupted_machine(), None);
}

#[test]
fn direct_and_development_connections_never_trigger_remote_recovery() {
    for route in [
        Route::Development,
        Route::Direct("https://example.test".into()),
    ] {
        let owner = Owner::new(&machine(), route);
        let mut machines = Machines::default();
        machines.recovery.remember(&owner, Some("Local"));
        assert_eq!(machines.interrupted_machine(), None);
        assert_eq!(
            machines.recovery.arrival(&owner, false),
            Arrival::Background
        );
    }
}
