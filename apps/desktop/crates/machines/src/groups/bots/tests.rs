use super::*;
use crate::sandbox::Sandbox;
use serde_json::{Value, from_value, json};

fn guest() -> BotGuest {
    BotGuest {
        server: "vm".into(),
        installation: "vm-installation".into(),
        device: "guest".into(),
        provider: "daytona".into(),
        owner_device: CLOUD.into(),
        public_key: "pinned".into(),
        workspaces: vec!["home".into(), "other".into()],
    }
}

fn presence() -> Presence {
    from_value(json!({"machines":[
        {"name":"Bot","deviceId":"guest","publicKey":"pinned","serverId":"vm","online":false,
        "ephemeral":{"provider":"daytona","ownerDeviceId":CLOUD}}
    ]}))
    .unwrap()
}

fn host() -> Route {
    Route {
        machine:from_value(json!({"id":"studio","machineId":"mac-install","name":"Mac","version":"1","platform":"darwin"})).unwrap(),
        client:Client::new("http://localhost",None).unwrap(),
        device:"mac".into()
    }
}

fn owner() -> Arc<Owner> {
    Arc::new(
        Owner::new(
            CloudSession::new("https://example.org", "unit").unwrap(),
            CLOUD,
            &[host()],
            &presence(),
        )
        .unwrap(),
    )
}

fn sandbox(extra: Value) -> Sandbox {
    let mut row = json!({"id":"box","deviceId":"guest","machineId":"cloud:guest","createdOn":CLOUD,
        "name":"Bot","projectId":"seed","state":"ready","power":"paused","createdAt":"2026-08-01",
        "provider":"daytona","profileId":"profile","workspaceId":"home"});
    row.as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    let mut result: Sandbox = from_value(row).unwrap();
    result.source = crate::sandbox_api::Source::Cloud;
    result
}

#[test]
fn offline_sandbox_requires_one_unchanged_registration_and_key() {
    let expected = guest();
    let mut roster = presence();
    assert!(expected.registration(&roster).is_some());
    for other in [
        BotGuest {
            device: "changed".into(),
            ..guest()
        },
        BotGuest {
            server: "other".into(),
            ..guest()
        },
        BotGuest {
            owner_device: "mac".into(),
            ..guest()
        },
        BotGuest {
            provider: "tart".into(),
            ..guest()
        },
        BotGuest {
            provider: "e2b".into(),
            ..guest()
        },
        BotGuest {
            public_key: "new".into(),
            ..guest()
        },
        BotGuest {
            public_key: String::new(),
            ..guest()
        },
    ] {
        assert!(other.registration(&roster).is_none());
    }
    roster.machines[0].server_id = Some("cloud:guest".into());
    assert!(expected.registration(&roster).is_some());
    roster.machines.push(
        from_value(json!({"name":"Other","deviceId":"other","serverId":"VM","online":true}))
            .unwrap(),
    );
    assert!(expected.registration(&roster).is_none());
}

#[test]
fn workspace_links_a_bot_without_equating_its_home_project_to_the_provisioning_project() {
    let target = BotSandbox::resolve(
        guest(),
        owner(),
        &[sandbox(json!({"remoteProjectId":"checkout"}))],
    )
    .unwrap();
    assert_eq!(target.workspace(), "home");
    assert_eq!(target.id(), "box");
    assert!(target.owner_connection().is_none());
    assert_eq!(target.power(), BotSandboxPower::Paused);
    assert_eq!(
        target.check(&[sandbox(json!({"power":"waking"}))]).unwrap(),
        BotSandboxPower::Waking
    );
    assert_eq!(
        target
            .check(&[sandbox(json!({"power":null,"machineId":"vm"}))])
            .unwrap(),
        BotSandboxPower::Ready
    );
}

#[test]
fn only_the_explicit_paused_offer_can_wake_once() {
    use BotSandboxPower::*;
    let mut target = BotSandbox::resolve(guest(), owner(), &[sandbox(json!({}))]).unwrap();
    for shown in [Ready, Waking, Paused] {
        target.power = shown;
        for verified in [Ready, Waking, Paused] {
            for current in [Ready, Waking, Paused] {
                assert_eq!(
                    target.can_wake(verified, current),
                    (shown, verified, current) == (Paused, Paused, Paused)
                );
            }
        }
    }
}

#[test]
fn no_owner_substitution_and_no_fallback_between_cloud_and_host() {
    let mut guest = guest();
    let mut presence = presence();
    presence.machines.push(
        from_value(json!({"deviceId":"mac","name":"Studio","serverId":"studio","online":true}))
            .unwrap(),
    );
    let cloud = CloudSession::new("https://example.org", "unit").unwrap();
    let local = Arc::new(Owner::new(cloud.clone(), "mac", &[host()], &presence).unwrap());
    assert!(Owner::new(cloud.clone(), "mac", &[host(), host()], &presence).is_none());
    assert!(BotSandbox::resolve(guest.clone(), local.clone(), &[sandbox(json!({}))]).is_none());
    guest.owner_device = "mac".into();
    guest.provider = "apple-container".into();
    let mut row = sandbox(json!({"provider":"apple-container","createdOn":"studio","power":null}));
    assert!(BotSandbox::resolve(guest.clone(), local.clone(), &[row.clone()]).is_none());
    row.source = crate::sandbox_api::Source::Server;
    assert!(BotSandbox::resolve(guest.clone(), owner(), &[row.clone()]).is_none());
    let target = BotSandbox::resolve(guest, local, &[row.clone()]).unwrap();
    assert!(target.owner_connection().is_some());
    row.created_on = Some("other".into());
    assert!(target.check(&[row]).is_err());
    presence.machines[1].device_id = CLOUD.into();
    assert!(Owner::new(cloud, CLOUD, &[host()], &presence).is_none());
}

#[test]
fn recheck_refuses_changed_workspace_device_or_lifetime_and_non_bot_guests() {
    let target = BotSandbox::resolve(guest(), owner(), &[sandbox(json!({}))]).unwrap();
    for field in [
        json!({"id":"substitute"}),
        json!({"id":"../box"}),
        json!({"deviceId":"replacement"}),
        json!({"previousDeviceIds":["guest"]}),
        json!({"replacingDevice":"old"}),
        json!({"machineId":"vm-installation"}),
        json!({"provider":"modal"}),
        json!({"profileId":"replacement"}),
        json!({"projectId":"other"}),
        json!({"createdOn":"studio"}),
        json!({"createdAt":"tomorrow"}),
        json!({"accountId":"other"}),
        json!({"workspaceId":null}),
        json!({"workspaceId":"other"}),
        json!({"workspaceId":"HOME"}),
        json!({"archivedAt":"now"}),
        json!({"destroyingForArchive":true}),
        json!({"state":"destroying"}),
        json!({"runner":{"projectId":"runner"}}),
        json!({"agentId":"agent"}),
        json!({"agent":{}}),
        json!({"placeholderPending":true}),
        json!({"power":"stopping"}),
        json!({"state":"failed"}),
    ] {
        assert!(target.check(&[sandbox(field.clone())]).is_err(), "{field}");
    }
}

#[test]
fn duplicate_claims_suppress_the_offer_even_when_the_other_record_is_archived() {
    let owner = owner();
    let row = sandbox(json!({}));
    for extra in [
        json!({"id":"other","workspaceId":"other","state":"archived"}),
        json!({"id":"other","deviceId":"peer","machineId":"other"}),
        json!({"id":"BOX","deviceId":"peer","machineId":"other","workspaceId":"other"}),
        json!({"id":"other","deviceId":"peer","machineId":"other","workspaceId":"other","previousDeviceIds":["Guest"]}),
    ] {
        assert!(
            BotSandbox::resolve(guest(), owner.clone(), &[row.clone(), sandbox(extra)]).is_none()
        );
    }
}
