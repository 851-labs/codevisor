use super::*;
use serde_json::{Value, from_value, json};

fn route(server: &str, device: &str) -> (Machine, Client, String) {
    let machine = from_value(json!({
        "id":server, "machineId":format!("instance-{server}"),
        "name":"Machine", "version":"1", "platform":"darwin"
    }))
    .unwrap();
    let client = Client::remote("http://127.0.0.1:0", "test".into()).unwrap();
    (machine, client, device.into())
}

fn roster() -> Presence {
    from_value(json!({"machines":[
        {"deviceId":"mac", "serverId":"studio", "name":"Studio", "online":true, "tunnel":{}},
        {"deviceId":"guest", "serverId":"vm", "name":"VM", "online":true, "tunnel":{},
            "ephemeral":{"ownerDeviceId":"mac","provider":"tart"}}
    ]}))
    .unwrap()
}

fn info(server: &str, device: &str) -> ServerInfo {
    from_value(json!({
        "id":server, "machineId":format!("instance-{server}"), "cloudDeviceId":device,
        "name":"Machine", "version":"1", "platform":"darwin"
    }))
    .unwrap()
}

fn records(sandbox: Value, profile: Value) -> Records {
    let mut record = json!({
        "id":"box", "deviceId":"guest", "machineId":"cloud:guest", "createdOn":"studio",
        "name":"VM", "projectId":"project", "state":"ready", "createdAt":"2026-01-01T00:00:00Z",
        "profileId":"profile", "profileName":"Old name", "provider":"tart", "accountId":"account"
    });
    record
        .as_object_mut()
        .unwrap()
        .extend(sandbox.as_object().unwrap().clone());
    let mut current = json!({
        "id":"profile", "name":"Studio VM", "provider":"tart", "accountId":"account", "values":{}
    });
    current
        .as_object_mut()
        .unwrap()
        .extend(profile.as_object().unwrap().clone());
    Records {
        sandboxes: from_value(json!([record])).unwrap(),
        profiles: from_value(json!([current])).unwrap(),
    }
}

fn local() -> (Route, ConnectionId) {
    let (machine, client, device) = route("studio", "mac");
    (
        Route {
            machine,
            client,
            device,
        },
        route("vm", "guest").1.connection_id(),
    )
}

#[test]
fn one_owner_read_serves_two_approved_guests_and_skips_unrelated_machines() {
    let mut presence = roster();
    presence.machines.extend(
        from_value::<Vec<crate::cloud::Device>>(json!([
            {"deviceId":"other", "serverId":"vm2", "name":"VM", "online":true, "tunnel":{},
                "ephemeral":{"ownerDeviceId":"mac","provider":"tart"}},
            {"deviceId":"unused", "serverId":"desk", "name":"Desk", "online":true, "tunnel":{}}
        ]))
        .unwrap(),
    );
    let mut host = route("studio", "mac");
    host.1 = Client::new("http://localhost", None).unwrap();
    let first = route("vm", "guest");
    let second = route("vm2", "other");
    let routes = vec![
        first.clone(),
        route("desk", "unused"),
        host.clone(),
        second.clone(),
    ];
    let mut batches = routes::batches(&presence, routes);
    assert_eq!(batches.len(), 1);
    let batch = batches.pop().unwrap();
    let owner = batch.server.as_ref().unwrap();
    assert_eq!(owner.client.connection_id(), host.1.connection_id());
    assert_eq!(batch.guests.len(), 2);

    let mut records = records(json!({}), json!({}));
    let mut other = records.sandboxes[0].clone();
    other.id = "second-box".into();
    other.device_id = Some("other".into());
    other.machine_id = Some("vm2".into());
    records.sandboxes.push(other);
    let matches = batch
        .guests
        .iter()
        .filter_map(|guest| {
            records.resolve(
                guest.client.connection_id(),
                &info(&guest.machine.id, &guest.device),
                &presence,
                Some(owner),
            )
        })
        .collect();
    let groups = SandboxGroups::unambiguous(matches);
    let expected = SandboxGroup {
        profile_id: "profile".into(),
        name: "Studio VM".into(),
        provider: "tart".into(),
        owner_device_id: "mac".into(),
        owner: Some(host.1.connection_id()),
        host_machine_id: Some("studio".into()),
        account_id: Some("account".into()),
    };
    assert_eq!(groups.get(first.1.connection_id()), Some(&expected));
    assert_eq!(groups.get(second.1.connection_id()), Some(&expected));
    assert!(groups.get(host.1.connection_id()).is_none());
}

#[test]
fn conflicting_routes_and_stale_cloud_aliases_cannot_authorize_an_owner() {
    let host = route("studio", "mac");
    let guest = route("vm", "guest");
    let eligible = |presence: &Presence, extra| {
        let mut routes = vec![host.clone(), guest.clone()];
        routes.extend(extra);
        !routes::batches(presence, routes).is_empty()
    };
    let mut aliased = route("unused", "elsewhere");
    aliased.1 = guest.1.clone();
    let mut reused = route("reinstalled", "other");
    reused.0.machine_id.clone_from(&host.0.machine_id);
    let mut presence = roster();
    assert!(eligible(&presence, vec![]));
    assert!(routes::batches(&presence, vec![guest.clone()]).is_empty());
    for other in [
        route("STUDIO", "different"),
        route("another", "GUEST"),
        route("cloud:mac", "different"),
        reused,
        aliased,
    ] {
        assert!(!eligible(&presence, vec![other]));
    }
    presence.machines[1].server_id = Some("previous".into());
    assert!(!eligible(&presence, vec![]));
    presence.machines[1].server_id = None;
    presence.machines[0].online = false;
    assert!(!eligible(&presence, vec![]));
    presence.machines[0].online = true;
    presence.machines.push(
        from_value(json!({
            "deviceId":"old", "serverId":"VM", "online":false, "name":"Stale"
        }))
        .unwrap(),
    );
    assert!(!eligible(&presence, vec![]));
}

#[test]
fn owner_verification_pins_installation_server_and_cloud_account() {
    let (host, _) = local();
    let mut actual = info("studio", "mac");
    assert!(host.matches(&actual));
    actual.machine_id = Some("reinstalled".into());
    assert!(!host.matches(&actual));
    actual.machine_id.clone_from(&host.machine.machine_id);
    actual.id = "other".into();
    assert!(!host.matches(&actual));
    assert!(!host.matches(&info("studio", "another-account")));
}

#[test]
fn orchard_has_a_creator_connection_without_a_mac_placement() {
    let mut presence = roster();
    let owner = route("studio", "mac");
    let guest = route("vm", "guest");
    let routes = vec![owner.clone(), guest.clone()];
    let provider = json!({"provider":"tart-orchard"});
    let data = records(provider.clone(), provider);
    presence.machines[1].ephemeral.as_mut().unwrap().provider = "tart-orchard".into();
    let batches = routes::batches(&presence, routes.clone());
    let found = data
        .resolve(
            guest.1.connection_id(),
            &info("vm", "guest"),
            &presence,
            batches[0].server.as_ref(),
        )
        .unwrap();
    let Display::Group(group) = found.display else {
        panic!()
    };
    assert_eq!(group.owner, Some(owner.1.connection_id()));
    assert!(group.host_machine_id.is_none());

    presence.machines[1]
        .ephemeral
        .as_mut()
        .unwrap()
        .owner_device_id = Some("MAC".into());
    assert!(routes::batches(&presence, routes).is_empty());
}

#[test]
fn a_merged_list_cannot_substitute_another_device_creator_or_profile() {
    let (host, guest) = local();
    let presence = roster();
    let info = info("vm", "guest");
    let resolve = |records: &Records| records.resolve(guest, &info, &presence, Some(&host));
    assert!(resolve(&records(json!({}), json!({}))).is_some());
    for patch in [
        json!({"createdOn":"mac"}),
        json!({"createdOn":"codevisor-cloud"}),
        json!({"createdOn":null}),
        json!({"deviceId":"other"}),
        json!({"machineId":"cloud:previous"}),
        json!({"machineId":"different"}),
        json!({"platform":"linux"}),
        json!({"id":".."}),
        json!({"state":"archived"}),
        json!({"provider":"apple-container"}),
        json!({"profileId":"deleted"}),
        json!({"accountId":"moved"}),
        json!({"runner":{"projectId":"p"}}),
    ] {
        assert!(
            resolve(&records(patch.clone(), json!({}))).is_none(),
            "{patch}"
        );
    }
    for patch in [
        json!({"name":"   "}),
        json!({"name":"bad\nname"}),
        json!({"provider":"daytona"}),
        json!({"accountId":null}),
        json!({"values":{"machineId":"another-mac"}}),
    ] {
        assert!(
            resolve(&records(json!({}), patch.clone())).is_none(),
            "{patch}"
        );
    }
    let invalid = json!({"profileId":"profile/bad","accountId":null});
    assert!(
        resolve(&records(
            invalid,
            json!({"id":"profile/bad","accountId":null})
        ))
        .is_none()
    );
}

#[test]
fn duplicated_sandbox_device_or_profile_ids_never_select_the_first_row() {
    let (host, guest) = local();
    let presence = roster();
    let info = info("vm", "guest");
    let resolve = |records: &Records| records.resolve(guest, &info, &presence, Some(&host));
    let mut data = records(json!({}), json!({}));
    for patch in [
        json!({"deviceId":"another","machineId":"another-server","id":"BOX"}),
        json!({"id":"other","deviceId":"GUEST","machineId":"another-server"}),
        json!({"id":"other","deviceId":"old","machineId":"vm"}),
    ] {
        data.sandboxes.extend(records(patch, json!({})).sandboxes);
        assert!(resolve(&data).is_none());
        data.sandboxes.pop();
    }
    data.profiles
        .extend(records(json!({}), json!({"id":"PROFILE"})).profiles);
    assert!(resolve(&data).is_none());
}

fn cloud_records() -> Records {
    let mut records = records(
        json!({"provider":"daytona", "createdOn":"codevisor-cloud"}),
        json!({"provider":"daytona"}),
    );
    records.sandboxes[0].source = Source::Cloud;
    records.profiles[0].source = Source::Cloud;
    records
}

fn cloud_roster() -> Presence {
    let mut presence = roster();
    let origin = presence.machines[1].ephemeral.as_mut().unwrap();
    origin.owner_device_id = Some("codevisor-cloud".into());
    origin.provider = "daytona".into();
    presence
}

#[test]
fn cloud_profiles_have_no_new_chat_route_even_with_a_connected_mac() {
    let mut presence = cloud_roster();
    let guest = route("vm", "guest");
    let connection = guest.1.connection_id();
    let routes = vec![route("studio", "mac"), guest];
    let batches = routes::batches(&presence, routes.clone());
    assert_eq!(batches.len(), 1);
    assert!(batches[0].server.is_none());

    let mut data = cloud_records();
    let info = info("vm", "guest");
    let found = data.resolve(connection, &info, &presence, None).unwrap();
    let Display::Group(group) = found.display else {
        panic!()
    };
    assert_eq!(group.owner_device_id, "codevisor-cloud");
    assert_eq!(group.provider, "daytona");
    assert!(group.owner.is_none());
    assert!(group.host_machine_id.is_none());
    data.sandboxes[0].source = Source::Server;
    assert!(data.resolve(connection, &info, &presence, None).is_none());

    presence.machines[0].device_id = "codevisor-cloud".into();
    assert!(routes::batches(&presence, routes).is_empty());
}

#[test]
fn a_standalone_runner_requires_the_exact_live_sandbox_and_its_current_device() {
    let mut presence = cloud_roster();
    presence.machines[1].server_id = None;
    let mut proof = info("guest", "guest");
    proof.machine_id = None;
    proof.platform = "linux".into();
    proof.runner_sandbox = Some("box".into());
    let connection = route("guest", "guest").1.connection_id();
    let mut data = cloud_records();
    let resolve = |records: &Records| records.resolve(connection, &proof, &presence, None);
    assert!(resolve(&data).is_none());
    data.sandboxes[0].runner = Some(
        from_value(json!({
            "projectId":"runner-project", "accountId":"harness-account"
        }))
        .unwrap(),
    );
    let Display::Group(group) = resolve(&data).unwrap().display else {
        panic!()
    };
    assert_eq!(group.account_id.as_deref(), Some("account"));
    assert!(group.owner.is_none());
    data.sandboxes[0].id = "another".into();
    assert!(resolve(&data).is_none());
    data.sandboxes[0].id = "box".into();
    data.sandboxes[0].replacing_device = Some("old".into());
    assert!(resolve(&data).is_none());
    data.sandboxes[0].replacing_device = None;
    data.sandboxes[0].previous_device_ids = vec!["guest".into()];
    assert!(resolve(&data).is_none());
    data.sandboxes[0].previous_device_ids = vec!["old".into()];
    assert!(resolve(&data).is_some());
    data.sandboxes[0].remote_project_id = Some("different-project".into());
    assert!(resolve(&data).is_none());
}

#[test]
fn profile_and_sandbox_collisions_between_owners_only_hide_the_ambiguous_guests() {
    let (owner, guest) = local();
    let local = records(json!({}), json!({}))
        .resolve(guest, &info("vm", "guest"), &roster(), Some(&owner))
        .unwrap();
    let hosted = route("remote", "other").1.connection_id();
    let unrelated = route("third", "last").1.connection_id();
    let entry = |connection, profile: &str, sandbox: &str| Match {
        guest: connection,
        sandbox_id: sandbox.into(),
        display: Display::Group(SandboxGroup {
            profile_id: profile.into(),
            name: "Cloud VM".into(),
            provider: "modal".into(),
            owner_device_id: "codevisor-cloud".into(),
            owner: None,
            host_machine_id: None,
            account_id: None,
        }),
    };
    let groups = SandboxGroups::unambiguous(vec![
        entry(hosted, "PROFILE", "another-box"),
        entry(unrelated, "unique", "distinct"),
        local,
    ]);
    assert!(groups.get(guest).is_none());
    assert!(groups.get(hosted).is_none());
    assert_eq!(groups.get(unrelated).unwrap().profile_id, "unique");
    let groups = SandboxGroups::unambiguous(vec![
        entry(hosted, "profile1", "box"),
        entry(unrelated, "profile2", "BOX"),
    ]);
    assert_eq!(groups, SandboxGroups::default());
}

mod suspended;
