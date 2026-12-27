use super::{machines::Peer, *};
use crate::catalog::{Accounts, Availability, Profiles};
use serde_json::{from_value, json};
mod progressive;

fn info(id: &str, device: &str) -> ServerInfo {
    from_value(json!({
        "id":id, "machineId":format!("instance-{id}"), "cloudDeviceId":device,
        "name":id, "version":"0", "platform":"darwin", "features":["canonical-chat-v1"]
    }))
    .unwrap()
}

fn host(info: &ServerInfo) -> Host {
    let client = Client::new("http://127.0.0.1:31415", None).unwrap();
    client
        .bind_local(&desktop_core::navigation::Machine {
            id: info.id.clone(),
            machine_id: info.machine_id.clone(),
            name: info.name.clone(),
            platform: info.platform.clone(),
            version: info.version.clone(),
            icon: info.icon.clone(),
            features: info.features.clone(),
        })
        .unwrap();
    Host::new(client, info).unwrap()
}

fn data() -> Data {
    let mut data = Data {
        info: Some(info("here", "owner")),
        presence: from_value(json!({"machines":[
            {"serverId":"here","deviceId":"owner","name":"Desk","online":true},
            {"serverId":"there","deviceId":"peer","name":"Studio","online":true},
            {"serverId":"offline","deviceId":"away","name":"Laptop","online":false},
            {"serverId":"vm","deviceId":"guest","name":"Sandbox","online":true,
             "ephemeral":{"provider":"tart","ownerDeviceId":"peer"}}
        ]}))
        .unwrap(),
        ..Data::default()
    };
    data.set_roster(
        from_value(json!([
            {"id":"here","name":"Desk","online":true,"isCurrent":true},
            {"id":"vm","name":"Stale","online":true,"isCurrent":false}
        ]))
        .unwrap(),
    );
    data.catalog.vendors = from_value(json!({
        "capabilities":["tart"],
        "providers":[
            {"id":"tart","displayName":"Tart","sandboxNoun":"Tart VM","tested":true,
             "accountFields":[{"key":"host","label":"Mac","type":"machine","required":true,"capability":"tart"}],
             "profileFields":[]},
            {"id":"apple-container","displayName":"Containers","sandboxNoun":"container","tested":true,
             "accountFields":[],
             "profileFields":[{"key":"machineId","label":"Mac","type":"machine","required":true,"capability":"containers"}]}
        ]
    })).unwrap();
    data.catalog.accounts = from_value::<Accounts>(json!({"accounts":[
        {"id":"studio","label":"Shared","provider":"tart","values":{"host":"there"},"secretsSet":[]}
    ]}))
    .unwrap()
    .accounts;
    data.catalog.profiles = from_value::<Profiles>(json!({"profiles":[
        {"id":"vm","name":"Studio VM","provider":"tart","accountId":"studio","values":{}},
        {"id":"container","name":"Local","provider":"apple-container","values":{"machineId":"here"}},
        {"id":"missing","name":"Removed","provider":"tart","accountId":"deleted","values":{}}
    ]})).unwrap().profiles;
    data.catalog.availability = from_value::<Availability>(json!({"profiles":[
        {"profileId":"vm","disabledReason":"Runs on another Mac"},
        {"profileId":"container"}
    ]}))
    .unwrap()
    .profiles;
    data
}

struct Studio {
    capabilities: Vec<String>,
    availability: Option<Availability>,
}

impl Studio {
    fn peer(&self) -> Peer {
        Peer {
            host: host(&info("there", "peer")),
            capabilities: self.capabilities.clone(),
        }
    }
}

fn choices(mut data: Data, studio: Option<Studio>) -> ChatMachines {
    let composer = host(data.info.as_ref().unwrap());
    let local = composer.client.connection_id();
    let availability = Availability {
        profiles: std::mem::take(&mut data.catalog.availability),
    };
    let peer = studio.as_ref().map(Studio::peer);
    let routes = peer
        .iter()
        .map(|p| (p.host.info.id.clone(), p.host.client.clone()))
        .collect::<Vec<_>>();
    let (mut catalog, mut checks) = ChatMachines::checking(data, composer, None, &routes).unwrap();
    let id = peer.as_ref().map(|p| p.host.client.connection_id());
    checks.accept_peer(&mut catalog, "there", peer);
    checks.accept(
        &mut catalog,
        checks::Endpoint::Machine(local),
        Some(availability),
    );
    if let Some(id) = id {
        checks.accept(
            &mut catalog,
            checks::Endpoint::Machine(id),
            studio.unwrap().availability,
        );
    }
    catalog
}

fn studio() -> Studio {
    Studio {
        availability: Some(from_value(json!({"profiles":[{"profileId":"vm"}]})).unwrap()),
        capabilities: vec!["tart".into()],
    }
}

fn request() -> SandboxRequest {
    SandboxRequest {
        sandbox_id: "ABC".into(),
        profile_id: "vm".into(),
        project_id: "app".into(),
        harness_id: None,
        release_channel: "stable".into(),
    }
}

#[test]
fn persistent_choices_exclude_ephemeral_devices_and_require_a_connected_route() {
    let list = choices(data(), None);
    assert_eq!(list.machines.len(), 3);
    assert!(list.machine("vm").is_none());
    let current = list.machine("here").unwrap();
    assert!(current.is_current && current.is_available());
    assert!(current.supports("canonical-chat-v1"));
    let studio = list.machine("there").unwrap();
    assert!(studio.online && !studio.is_available());
    assert!(!list.machine("offline").unwrap().is_available());
    assert!(!list.profile("vm").unwrap().is_available());
    assert!(list.reserve(request()).is_err());
}

#[test]
fn capability_and_capacity_come_from_the_creator_even_when_the_composer_is_capable() {
    let mut peer = studio();
    peer.availability.as_mut().unwrap().profiles[0].disabled_reason =
        Some("Two VMs running".into());
    peer.availability.as_mut().unwrap().profiles[0].full = true;
    let full = choices(data(), Some(peer));
    let vm = full.profile("vm").unwrap();
    assert_eq!(
        vm.availability,
        ChatAvailability::Full("Two VMs running".into())
    );
    assert_eq!(vm.machine_noun, "Tart VM");
    assert_eq!(vm.account_name.as_deref(), Some("Shared"));
    assert_eq!(vm.host_name.as_deref(), Some("Studio"));
    assert!(full.reserve(request()).is_err());
    assert!(full.restore(request()).is_ok());

    let mut peer = studio();
    peer.capabilities.clear();
    assert!(choices(data(), Some(peer)).reserve(request()).is_err());
    let mut peer = studio();
    peer.availability = None;
    let unavailable = choices(data(), Some(peer));
    assert!(
        matches!(unavailable.profile("vm").unwrap().availability,ChatAvailability::Unavailable(ref reason) if reason.contains("Refresh"))
    );
    assert!(unavailable.reserve(request()).is_err());

    let list = choices(data(), Some(studio()));
    assert!(list.machine("there").unwrap().can_host("tart"));
    assert_eq!(list.reserve(request()).unwrap().sandbox_id(), "abc");
    assert!(!list.profile("missing").unwrap().is_available());
    let local = list.profile("container").unwrap();
    assert_eq!(local.host_machine_id.as_deref(), Some("here"));
    assert!(!local.is_available());
}

#[test]
fn a_connected_host_without_the_sandbox_service_does_not_leave_availability_pending() {
    let mut peer = studio();
    peer.availability = None;
    peer.capabilities.clear();
    let result = choices(data(), Some(peer));
    assert_eq!(
        result.profile("vm").unwrap().availability,
        ChatAvailability::Unavailable("Studio can’t run this sandbox profile.".into())
    );
    assert!(result.reserve(request()).is_err());
    let disconnected = choices(data(), None);
    assert_eq!(
        disconnected.profile("vm").unwrap().availability,
        ChatAvailability::Unavailable("The sandbox host isn’t connected.".into())
    );
}

#[test]
fn provider_and_platform_determine_which_sandboxes_wait_for_send() {
    for (provider, platform, expected) in [
        ("instabox", "darwin", true),
        ("instabox", "linux", false),
        ("daytona", "win32", true),
        ("daytona", "linux", false),
        ("runpod", "linux", true),
        ("tart", "darwin", false),
    ] {
        let profile: crate::catalog::Profile = from_value(json!({
            "id":"chosen","name":"Chosen","provider":provider,"values":{"platform":platform}
        }))
        .unwrap();
        assert_eq!(profile.waits_for_send(), expected, "{provider} {platform}");
    }
}

#[test]
fn conflicting_roster_entries_cannot_redirect_a_machine_selection() {
    let mut data = data();
    let composer = host(data.info.as_ref().unwrap());
    data.machines.push(
        from_value(json!({
            "id":"THERE","name":"Ambiguous","online":true,"isCurrent":false
        }))
        .unwrap(),
    );
    assert!(ChatMachines::checking(data, composer, None, &[]).is_err());
}

#[test]
fn composer_connections_must_be_unique_and_unaliased() {
    let client = host(&info("here", "owner")).client;
    let other = host(&info("there", "peer")).client;
    let mut routes = vec![("here".into(), client.clone())];
    assert_eq!(
        machines::composer_id(&client, &routes).unwrap(),
        Some("here")
    );
    routes.push(("there".into(), client.clone()));
    assert!(machines::composer_id(&client, &routes).is_err());
    routes[1] = ("HERE".into(), other);
    assert!(machines::composer_id(&client, &routes).is_err());
}

#[test]
fn held_capacity_matches_only_the_original_target_project_and_release_channel() {
    let list = choices(data(), Some(studio()));
    let reservation = list.reserve(request()).unwrap();
    let mut target = list.profile("vm").unwrap().clone();
    target.availability = ChatAvailability::Full("At capacity".into());
    target.host_name = Some("Renamed".into());
    assert!(reservation.matches(&target, "APP", "stable"));
    assert!(!reservation.matches(&target, "other", "stable"));
    assert!(!reservation.matches(&target, "app", "alpha"));
    target.host_machine_id = Some("here".into());
    assert!(!reservation.matches(&target, "app", "stable"));
    target.host_machine_id = Some("there".into());
    target.account_id = Some("another".into());
    assert!(!reservation.matches(&target, "app", "stable"));
}

#[test]
fn preflight_rechecks_the_actual_hosts_profile_and_capability() {
    use crate::fields::Value;

    let list = choices(data(), Some(studio()));
    let profile = list.profile("vm").unwrap();
    let mut host = data().catalog;
    host.availability.clear();
    profile.verify(&host).unwrap();
    host.vendors.capabilities.clear();
    assert!(profile.verify(&host).is_err());
    host.vendors.capabilities.push("tart".into());
    host.accounts[0]
        .values
        .insert("host".into(), Value::Text("here".into()));
    assert!(profile.verify(&host).is_err());
}

#[test]
fn progressive_profiles_publish_metadata_without_allowing_a_reservation() {
    let data = data();
    let composer = host(data.info.as_ref().unwrap());
    let (catalog, _) = ChatMachines::checking(
        data,
        composer,
        None,
        &[("there".into(), studio().peer().host.client)],
    )
    .unwrap();
    assert_eq!(
        catalog.profile("vm").unwrap().availability,
        ChatAvailability::Checking
    );
    assert_eq!(
        catalog.profile("vm").unwrap().host_name.as_deref(),
        Some("Studio")
    );
    let other = catalog.machine("there").unwrap();
    assert_eq!(other.availability, ChatAvailability::Checking);
    assert!(other.connection_id.is_none());
    assert!(matches!(
        catalog.profile("missing").unwrap().availability,
        ChatAvailability::Unavailable(_)
    ));
    assert!(catalog.reserve(request()).is_err());
    assert!(catalog.restore(request()).is_err());
}
