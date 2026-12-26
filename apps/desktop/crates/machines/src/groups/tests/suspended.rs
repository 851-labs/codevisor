use super::*;

fn guest() -> Route {
    let (machine, client, device) = route("vm", "guest");
    Route {
        machine,
        client,
        device,
    }
}

#[test]
fn power_follows_the_verified_owner_even_if_the_guest_cannot_answer() {
    let (host, _) = local();
    let mut presence = roster();
    let guest = guest();
    let id = guest.client.connection_id();
    for online in [true, false] {
        presence.machines[1].online = online;
        for power in ["paused", "waking"] {
            let mut data = records(json!({"power": power}), json!({}));
            data.profiles.clear();
            let link = data.suspended(&guest, &presence, Some(&host)).unwrap();
            let view = SandboxGroups::unambiguous(vec![link]);
            assert!(view.get(id).is_none());
            let sleep = view.suspended(id).unwrap();
            assert_eq!(sleep.owner, Some(host.client.connection_id()));
            assert_eq!(sleep.owner_device_id, "mac");
            assert_eq!(sleep.provider, "tart");
            assert!(view.suspended(host.client.connection_id()).is_none());
            assert_eq!(guest.registration(&presence).is_some(), online);
            assert!(
                data.resolve(id, &info("vm", "guest"), &presence, Some(&host))
                    .is_none()
            );
        }
    }
}

#[test]
fn a_power_record_cannot_quiet_a_replacement_guest_or_live_machine() {
    let presence = roster();
    let guest = guest();
    let (host, _) = local();
    for patch in [
        json!({}),
        json!({"power":"unexpected"}),
        json!({"state":"creating","power":"paused"}),
        json!({"power":"paused","deviceId":"other"}),
        json!({"power":"paused","provider":"apple-container"}),
        json!({"power":"waking","platform":"linux"}),
        json!({"power":"waking","previousDeviceIds":["guest"]}),
        json!({"power":"paused","createdOn":"elsewhere"}),
        json!({"power":"waking","replacingDevice":"guest"}),
        json!({"power":"waking","machineId":"other"}),
        json!({"power":"paused","placeholderPending":true}),
        json!({"power":"waking","runner":{"projectId":"p","accountId":"a"}}),
    ] {
        let data = records(patch.clone(), json!({}));
        assert!(
            data.suspended(&guest, &presence, Some(&host)).is_none(),
            "{patch}"
        );
    }
    let mut data = records(json!({"power":"paused"}), json!({}));
    assert!(data.suspended(&guest, &presence, None).is_none());
    data.sandboxes.push(data.sandboxes[0].clone());
    assert!(data.suspended(&guest, &presence, Some(&host)).is_none());
}

#[test]
fn cloud_suspension_cannot_override_a_conflicting_owner_or_heading() {
    let mut data = cloud_records();
    data.sandboxes[0].power = Some(crate::sandbox::Power::Paused);
    let remote = guest();
    let presence = cloud_roster();
    let sleep = data.suspended(&remote, &presence, None).unwrap();
    let (host, other) = local();
    let group = records(json!({"id":"BOX"}), json!({}))
        .resolve(other, &info("vm", "guest"), &roster(), Some(&host))
        .unwrap();
    let merged = SandboxGroups::unambiguous(vec![sleep, group]);
    assert_eq!(merged, SandboxGroups::default());
}

#[test]
fn an_offline_guest_is_only_considered_for_display_with_a_live_owner() {
    let routes = vec![route("vm", "guest"), route("studio", "mac")];
    let mut presence = roster();
    presence.machines[1].online = false;
    let batches = routes::batches(&presence, routes.clone());
    assert_eq!(batches.len(), 1);
    assert!(batches[0].guests[0].registration(&presence).is_none());
    presence.machines[0].online = false;
    assert!(routes::batches(&presence, routes).is_empty());
}
