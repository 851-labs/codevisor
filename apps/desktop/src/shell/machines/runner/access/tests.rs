use super::{Access, MachineAccess, registration};
use desktop_account::SandboxDevice;

fn roster() -> MachineAccess {
    let mut access = MachineAccess::default();
    access.sandboxes.insert(
        "remote".into(),
        SandboxDevice {
            provider: "daytona".into(),
            owner_device_id: "codevisor-cloud".into(),
        },
    );
    access
        .verified_keys
        .insert("remote".into(), "verified".into());
    access
}

fn check(access: &MachineAccess) -> Access {
    registration(
        Some(access),
        "daytona",
        "remote",
        "expected",
        Some("expected"),
    )
}

#[test]
fn a_delayed_roster_or_pin_cannot_start_a_connection() {
    let mut access = roster();
    assert_eq!(check(&access), Access::Connect);
    assert_eq!(
        registration(None, "daytona", "remote", "expected", Some("expected")),
        Access::Syncing
    );
    assert_eq!(
        registration(Some(&access), "daytona", "remote", "expected", None),
        Access::Syncing
    );
    access.verified_keys.clear();
    assert_eq!(check(&access), Access::Syncing);
}

#[test]
fn require_agreement_between_cloud_the_session_and_the_local_key() {
    let mut access = roster();
    assert_eq!(
        registration(
            Some(&access),
            "daytona",
            "remote",
            "expected",
            Some("other")
        ),
        Access::Denied
    );
    access.changed_keys.insert("remote".into());
    assert_eq!(check(&access), Access::Denied);
    access.changed_keys.clear();
    access.local_device_id = Some("remote".into());
    assert_eq!(check(&access), Access::Denied);
}

#[test]
fn a_verified_ordinary_machine_or_other_provider_cannot_receive_a_sandbox_chat() {
    let mut access = roster();
    access.sandboxes.get_mut("remote").unwrap().provider = "modal".into();
    assert_eq!(check(&access), Access::Denied);
    access.sandboxes.get_mut("remote").unwrap().provider = "daytona".into();
    access.sandboxes.get_mut("remote").unwrap().owner_device_id = "another".into();
    assert_eq!(check(&access), Access::Denied);
    access.sandboxes.clear();
    assert_eq!(check(&access), Access::Denied);
}
