use super::*;

fn cloud(token: &str) -> CloudSession {
    CloudSession::new("https://cloud.example.test", token).unwrap()
}

fn endpoint(name: &str, device: &str) -> Endpoint {
    (
        Machine {
            machine_id: Some(format!("instance-{name}")),
            id: name.into(),
            name: name.into(),
            platform: "linux".into(),
            version: "1".into(),
            icon: None,
            features: vec![],
        },
        Client::new(&format!("https://{name}.example.test"), None).unwrap(),
        device.into(),
    )
}

fn roster() -> MachineAccess {
    MachineAccess {
        sandboxes: [(
            "guest-device".into(),
            SandboxDevice {
                provider: "tart".into(),
                owner_device_id: "owner-device".into(),
            },
        )]
        .into(),
        ..Default::default()
    }
}

#[test]
fn only_connected_sandbox_guests_trigger_group_discovery() {
    let cloud = cloud("first");
    let guest = endpoint("guest", "guest-device");
    let owner = endpoint("owner", "owner-device");
    assert!(Scope::new(&cloud, &roster(), &[owner]).is_none());
    assert!(
        Scope::new(
            &cloud,
            &MachineAccess::default(),
            std::slice::from_ref(&guest)
        )
        .is_none()
    );
    assert!(Scope::new(&cloud, &roster(), &[guest.clone(), guest]).is_none());
}

#[test]
fn identity_and_cloud_session_bound_the_lifetime_of_group_metadata() {
    let account = cloud("first");
    let mut guest = endpoint("guest", "guest-device");
    let host = endpoint("host", "owner-device");
    let scope = Scope::new(&account, &roster(), &[guest.clone(), host.clone()]).unwrap();
    let next = |cloud: &CloudSession, guest: Endpoint| {
        Scope::new(cloud, &roster(), &[host.clone(), guest]).unwrap()
    };
    assert!(scope.matches(&next(&account, guest.clone())));
    assert!(!scope.matches(&next(&cloud("second"), guest.clone())));
    assert!(!scope.matches(&next(&account, endpoint("guest", "guest-device"))));
    assert!(
        !scope.matches(&Scope::new(&account, &roster(), std::slice::from_ref(&guest)).unwrap())
    );
    guest.0.machine_id = Some("replaced".into());
    assert!(!scope.matches(&next(&account, guest)));
}

#[test]
fn stale_owners_or_providers_cannot_offer_a_new_chat() {
    let endpoints = [
        endpoint("guest", "guest-device"),
        endpoint("host", "owner-device"),
        endpoint("another", "third-device"),
    ];
    let guest = endpoints[0].1.connection_id();
    let owner = endpoints[1].1.connection_id();
    let scope = Scope::new(&cloud("first"), &roster(), &endpoints).unwrap();
    let mut group = SandboxGroup {
        profile_id: "profile".into(),
        name: "Build".into(),
        provider: "tart".into(),
        owner_device_id: "owner-device".into(),
        owner: Some(owner),
        host_machine_id: Some("host".into()),
        account_id: None,
    };
    assert!(scope.approves(guest, &group));
    assert!(!scope.approves(owner, &group));
    group.owner = Some(endpoints[2].1.connection_id());
    assert!(!scope.approves(guest, &group));
    group.owner = None;
    assert!(!scope.approves(guest, &group));
    group.owner_device_id = "third-device".into();
    assert!(!scope.approves(guest, &group));
    group.owner_device_id = "owner-device".into();
    group.provider = "runpod".into();
    assert!(!scope.approves(guest, &group));
}

#[test]
fn only_cloud_owned_guests_can_report_power_without_a_host_connection() {
    let endpoints = [
        endpoint("guest", "guest-device"),
        endpoint("host", "owner-device"),
    ];
    let guest = endpoints[0].1.connection_id();
    let mut access = roster();
    let origin = access.sandboxes.get_mut("guest-device").unwrap();
    origin.provider = "daytona".into();
    origin.owner_device_id = "codevisor-cloud".into();
    let scope = Scope::new(&cloud("first"), &access, &endpoints).unwrap();
    assert!(scope.approves_owner(guest, "daytona", "codevisor-cloud", None));
    assert!(!scope.approves_owner(
        guest,
        "daytona",
        "codevisor-cloud",
        Some(endpoints[1].1.connection_id())
    ));
    assert!(!scope.approves_owner(guest, "daytona", "owner-device", None));
}
