use super::{Access, Route, choice, registration::guest};
use desktop_core::{Client, navigation::Machine};
use desktop_machines::{ChatAvailability, CloudSession, ReadySandbox, SandboxProfile};

fn route(id: &str, device: &str) -> Route {
    Route {
        scope: id.into(),
        client: Client::remote("http://127.0.0.1:1234", "test".into()).unwrap(),
        device: Some(device.into()),
        machine: Machine {
            id: id.into(),
            machine_id: Some(format!("instance-{device}")),
            name: id.into(),
            version: "1".into(),
            icon: None,
            features: vec![],
            platform: "linux".into(),
        },
    }
}

fn access(routes: Vec<Route>) -> Access {
    Access {
        cloud: CloudSession::new("https://example.invalid", "one").unwrap(),
        routes,
        channel: "stable",
    }
}

fn ready() -> ReadySandbox {
    ReadySandbox {
        device_id: "guest".into(),
        sandbox_id: "sandbox".into(),
        remote_project_id: "project".into(),
    }
}

#[test]
fn a_new_relay_can_join_but_may_not_replace_the_composer_or_change_account() {
    let prior = access(vec![route("home", "host")]);
    let mut next = access(prior.routes.clone());
    next.routes.push(route("new", "guest"));
    assert!(prior.still_approved(&next));
    next.channel = "alpha";
    assert!(!prior.still_approved(&next));
    next.channel = "stable";
    next.cloud = CloudSession::new("https://example.invalid", "two").unwrap();
    assert!(!prior.still_approved(&next));
    next.cloud = prior.cloud.clone();
    next.routes[0] = route("home", "host");
    assert!(!prior.still_approved(&next));
    next.routes[0] = prior.routes[0].clone();
    next.routes[0].machine.machine_id = Some("replacement".into());
    assert!(!prior.still_approved(&next));
}

#[test]
fn a_bot_cannot_be_sent_to_the_host_a_direct_client_or_an_ambiguous_guest() {
    let prior = access(vec![route("home", "host")]);
    let mut next = access(prior.routes.clone());
    let ready = ready();
    assert!(guest(&prior, &next, &ready).unwrap().is_none());
    next.routes.push(route("HOME", "guest"));
    assert!(guest(&prior, &next, &ready).is_err());
    next.routes[1] = route("new", "guest");
    let verified = guest(&prior, &next, &ready).unwrap().unwrap();
    assert_eq!(
        verified.client.connection_id(),
        next.routes[1].client.connection_id()
    );
    assert_eq!(verified.machine_id, "new");
    next.routes.push(route("other", "guest"));
    assert!(guest(&prior, &next, &ready).is_err());
    next.routes.pop();
    next.routes[1].client = Client::new("https://example.invalid", None).unwrap();
    assert!(guest(&prior, &next, &ready).is_err());
}

#[test]
fn profile_display_keeps_both_the_machine_and_provider_status() {
    let mut profile = SandboxProfile {
        id: "key".into(),
        name: "Studio".into(),
        provider: "local".into(),
        machine_noun: "machine".into(),
        account_id: None,
        account_name: Some("Personal".into()),
        host_machine_id: Some("desktop".into()),
        host_name: Some("Laptop".into()),
        capability: None,
        runs_in_cloud: false,
        waits_for_send: false,
        availability: ChatAvailability::Checking,
    };
    assert!(choice(&profile).unavailable.is_some());
    profile.availability = ChatAvailability::Full("Limit reached".into());
    assert_eq!(
        choice(&profile).unavailable.as_deref(),
        Some("Limit reached")
    );
    profile.availability = ChatAvailability::Available;
    assert!(choice(&profile).unavailable.is_none());
    assert_eq!(
        choice(&profile).detail.as_deref(),
        Some("Personal · Laptop")
    );
}

#[test]
fn claim_requires_the_original_guest_connection_and_machine() {
    let prior = access(vec![route("home", "host")]);
    let mut next = access(vec![route("new", "guest")]);
    let original = super::RegisteredGuest {
        ready: ready(),
        connection: next.routes[0].client.connection_id(),
        machine: "new".into(),
    };
    let matches = |active: &Access| {
        original.matches(&guest(&prior, active, &original.ready).unwrap().unwrap())
    };
    assert!(matches(&next));
    next.routes[0].machine.id = "replacement".into();
    assert!(!matches(&next));
    next.routes[0] = route("new", "guest");
    assert!(!matches(&next));
}
