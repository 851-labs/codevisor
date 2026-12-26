use super::*;
use crate::{
    links::Origin,
    pins::Store,
    roster::Change,
    test_support::{identity, machine, roster},
};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::sync::{
    oneshot::{self, error::TryRecvError},
    watch,
};

mod interruption;
#[path = "ownership_tests.rs"]
mod ownership;
mod reconnect;

struct Fixture {
    _dir: TempDir,
    store: Store,
    roster: Roster,
    remotes: Remotes,
}

impl Fixture {
    async fn new(list: Value) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let origin = Origin::parse("https://cloud.example").unwrap();
        let store = Store::new(dir.path().to_owned(), &origin, "account");
        let roster = roster(list);
        let pins = store.clone().reconcile(&roster, None).await;
        let mut remotes = Remotes::new(Arc::new(identity()), false, pins);
        remotes.configure(config("on", 7842));
        Self {
            _dir: dir,
            store,
            roster,
            remotes,
        }
    }

    fn start(&mut self, id: &str) -> Arc<Attempt> {
        self.start_route(id, None)
    }

    fn start_route(&mut self, id: &str, sandbox: Option<&str>) -> Arc<Attempt> {
        let machine = self.roster.registration(id).unwrap();
        let mut work = None;
        assert!(matches!(
            self.remotes.select(machine, sandbox, |attempt| {
                work = Some(attempt);
                Task::ready(())
            }),
            Some(Selection::Started)
        ));
        work.expect("machine should be selectable")
    }

    fn reject(&mut self, id: &str, sandbox: Option<&str>) {
        let machine = self.roster.registration(id).unwrap();
        assert!(
            self.remotes
                .select(machine, sandbox, |_| panic!("unexpected dial"))
                .is_none()
        );
    }

    fn connected(&mut self, id: &str) -> oneshot::Receiver<()> {
        let attempt = self.start(id);
        let (client, stop) = connection_for(id, &format!("server-{id}"), "instance");
        let event = self.remotes.finish(&attempt, Ok(client)).unwrap();
        assert!(matches!(event,AccountEvent::ConnectRemote {machine_id,..} if machine_id==id));
        stop
    }

    fn change(&mut self, notice: Value) -> Vec<AccountEvent> {
        let next = serde_json::from_value(notice).unwrap();
        self.roster.apply(Change::Presence(next));
        self.remotes.reconcile(&self.roster)
    }
}

fn config(tunnel: &str, port: u16) -> Config {
    serde_json::from_value(json!({"tunnel":tunnel,
        "relays":[{"url":"https://relay.example","quicPort":port}]}))
    .unwrap()
}

fn connection() -> (Connection, oneshot::Receiver<()>) {
    connection_for("A", "server-A", "instance")
}

fn connection_for(
    device: &str,
    server: &str,
    instance: &str,
) -> (Connection, oneshot::Receiver<()>) {
    let (lease, stop) = oneshot::channel();
    let proof = endpoint::Proof {
        identity: serde_json::from_value(json!({
            "id":server, "cloudDeviceId":device, "machineId":instance
        }))
        .unwrap(),
        rejected: watch::channel(false).1,
    };
    let connection = Connection::new(
        "http://127.0.0.1:4321",
        "bridge-only".to_owned(),
        proof,
        lease,
    )
    .unwrap();
    (connection, stop)
}

fn disconnected(events: Vec<AccountEvent>, expected: &[&str]) {
    let ids: Vec<_> = events
        .into_iter()
        .map(|event| match event {
            AccountEvent::DisconnectRemote(id) => id,
            _ => panic!("unexpected event"),
        })
        .collect();
    assert_eq!(ids, expected);
}

#[tokio::test]
async fn selection_reuses_a_remote_client_and_sign_out_releases_every_bridge_once() {
    let mut f = Fixture::new(json!([machine("A", 1), machine("B", 2)])).await;
    let attempt = f.start("A");
    let machine_a = f.roster.get("A").unwrap();
    assert_eq!(f.remotes.status(machine_a), Status::Connecting);
    assert!(
        f.remotes
            .select(machine_a, None, |_| panic!("duplicate dial"))
            .is_none()
    );
    let (connection, mut first) = connection();
    let opened = f.remotes.finish(&attempt, Ok(connection)).unwrap();
    let Some(Selection::Open(selected)) = f
        .remotes
        .select(machine_a, None, |_| panic!("unexpected redial"))
    else {
        panic!("expected bridge reuse")
    };
    for event in [opened, selected] {
        let printed = format!("{event:?}");
        assert!(!printed.contains("127.0.0.1") && !printed.contains("bridge-only"));
        let AccountEvent::ConnectRemote { machine_id, client } = event else {
            panic!("expected connection")
        };
        assert_eq!(machine_id, "A");
        assert!(client.is_remote());
        let request = client
            .request(reqwest::Method::GET, "/v1/info")
            .unwrap()
            .build()
            .unwrap();
        assert_eq!(request.headers()["authorization"], "Bearer bridge-only");
    }
    let mut second = f.connected("B");
    assert_eq!(first.try_recv(), Err(TryRecvError::Empty));
    disconnected(f.remotes.close(), &["A", "B"]);
    assert_eq!(first.try_recv(), Err(TryRecvError::Closed));
    assert_eq!(second.try_recv(), Err(TryRecvError::Closed));
    assert!(f.remotes.close().is_empty());
}

#[tokio::test]
async fn only_the_affected_bridge_is_revoked_on_route_change_offline_or_removal() {
    let mut a = machine("A", 1);
    let mut f = Fixture::new(json!([a, machine("B", 2)])).await;
    let mut first = f.connected("A");
    let mut second = f.connected("B");
    a["name"] = json!("New name");
    assert!(f.change(a.clone()).is_empty());
    a["tunnel"]["endpointId"] = json!("b".repeat(64));
    disconnected(f.change(a.clone()), &["A"]);
    assert_eq!(first.try_recv(), Err(TryRecvError::Closed));
    let mut next = f.connected("A");
    a["online"] = json!(false);
    disconnected(f.change(a), &["A"]);
    assert_eq!(next.try_recv(), Err(TryRecvError::Closed));
    assert!(
        f.remotes
            .select(f.roster.get("A").unwrap(), None, |_| panic!("offline dial"))
            .is_none()
    );
    assert_eq!(second.try_recv(), Err(TryRecvError::Empty));
    f.roster.apply(Change::Remove("B".into()));
    disconnected(f.remotes.reconcile(&f.roster), &["B"]);
    assert_eq!(second.try_recv(), Err(TryRecvError::Closed));
}

#[tokio::test]
async fn a_sandbox_is_removed_from_the_picker_and_cannot_keep_a_desktop_bridge() {
    let mut sandbox = machine("A", 1);
    let mut f = Fixture::new(json!([sandbox, machine("B", 2)])).await;
    let mut active = f.connected("A");
    sandbox["ephemeral"] = json!({"ownerDeviceId":"B","provider":"local"});
    disconnected(f.change(sandbox.clone()), &["A"]);
    assert_eq!(active.try_recv(), Err(TryRecvError::Closed));
    assert!(f.roster.get("A").is_none());
    let from_api = roster(json!([sandbox, machine("B", 2)]));
    assert_eq!(
        from_api.machines().map(Machine::id).collect::<Vec<_>>(),
        ["B"]
    );
}

#[tokio::test]
async fn changed_key_revokes_immediately_and_requires_persisted_review_before_redial() {
    let mut f = Fixture::new(json!([machine("A", 1)])).await;
    let mut active = f.connected("A");
    disconnected(f.change(machine("A", 2)), &["A"]);
    assert_eq!(active.try_recv(), Err(TryRecvError::Closed));
    let current = f.roster.get("A").unwrap();
    assert!(f.remotes.review(current).is_none());
    assert!(
        f.remotes
            .select(current, None, |_| panic!("unverified dial"))
            .is_none()
    );
    f.remotes.pins = f.store.clone().reconcile(&f.roster, None).await;
    assert_eq!(f.remotes.status(current), Status::KeyChanged);
    assert!(
        f.remotes
            .select(current, None, |_| panic!("untrusted dial"))
            .is_none()
    );
    let review = f.remotes.review(current).unwrap();
    let confirmed = f
        .remotes
        .pins
        .as_ref()
        .unwrap()
        .confirm(review.clone())
        .await
        .unwrap();
    f.remotes.reviewed(&f.roster, &review, confirmed);
    assert_eq!(f.remotes.reconnect_candidates(&f.roster, None), ["A"]);
    let dial = f.start("A");
    assert_eq!(dial.pin, machine("A", 2)["publicKey"]);
}

#[tokio::test]
async fn late_success_cannot_reopen_a_cancelled_attempt_even_after_the_original_route_returns() {
    let initial = machine("A", 1);
    let mut f = Fixture::new(json!([initial])).await;
    let stale = f.start("A");
    let mut replacement = initial.clone();
    replacement["serverId"] = json!("replacement");
    disconnected(f.change(replacement), &["A"]);
    assert!(f.change(initial).is_empty());
    let current = f.start("A");
    let (late, mut closed) = connection();
    assert!(f.remotes.finish(&stale, Ok(late)).is_none());
    assert_eq!(closed.try_recv(), Err(TryRecvError::Closed));
    assert!(matches!(
        f.remotes.finish(&current, Err(anyhow::anyhow!("transport error"))),
        Some(AccountEvent::DisconnectRemote(id)) if id == "A"
    ));
    assert_eq!(f.remotes.status(f.roster.get("A").unwrap()), Status::Retry);
    let retry = f.start("A");
    disconnected(f.remotes.close(), &["A"]);
    let (late, mut closed) = connection();
    assert!(f.remotes.finish(&retry, Ok(late)).is_none());
    assert_eq!(closed.try_recv(), Err(TryRecvError::Closed));
}

#[tokio::test]
async fn the_picker_offers_only_routes_permitted_by_the_authenticated_welcome() {
    let mut computer = machine("A", 1);
    computer["tunnel"]["relayUrl"] = json!("https://relay.example./");
    let mut f = Fixture::new(json!([computer])).await;
    assert_eq!(
        f.remotes.status(f.roster.get("A").unwrap()),
        Status::Connect
    );
    f.remotes.allow_direct_paths(true);
    for url in [
        "https://unknown.example",
        "http://relay.example",
        "https://relay.example/path",
    ] {
        computer["tunnel"]["relayUrl"] = json!(url);
        f.change(computer.clone());
        let target = f.roster.get("A").unwrap();
        assert!(matches!(f.remotes.status(target), Status::Unavailable(_)));
        assert!(
            f.remotes
                .select(target, None, |_| panic!("unapproved route"))
                .is_none()
        );
    }
}

#[tokio::test]
async fn changing_the_relay_map_or_direct_path_permission_revokes_existing_routes() {
    let mut lan = machine("B", 2);
    lan["tunnel"]["relayUrl"] = Value::Null;
    let mut f = Fixture::new(json!([machine("A", 1), lan])).await;
    let mut first = f.connected("A");
    f.remotes.configure(config("on", 7842));
    assert!(f.remotes.reconcile(&f.roster).is_empty());
    assert!(
        f.remotes
            .select(f.roster.get("B").unwrap(), None, |_| panic!(
                "direct path without consent"
            ))
            .is_none()
    );
    f.remotes.allow_direct_paths(true);
    disconnected(f.remotes.reconcile(&f.roster), &["A"]);
    assert_eq!(first.try_recv(), Err(TryRecvError::Closed));
    let mut second = f.connected("B");
    f.remotes.configure(config("on", 7843));
    disconnected(f.remotes.reconcile(&f.roster), &["B"]);
    assert_eq!(second.try_recv(), Err(TryRecvError::Closed));
    let stale = f.start("A");
    f.remotes.configure(config("off", 7843));
    disconnected(f.remotes.reconcile(&f.roster), &["A"]);
    assert!(f.remotes.finish(&stale, Ok(connection().0)).is_none());
    assert!(
        f.remotes
            .select(f.roster.get("A").unwrap(), None, |_| panic!(
                "tunnel disabled"
            ))
            .is_none()
    );
}

fn sandbox(id: &str, key: u8, owner: &str) -> Value {
    let mut device = machine(id, key);
    device["ephemeral"] = json!({"provider":"daytona","ownerDeviceId":owner});
    device
}

#[tokio::test]
async fn a_sandbox_bridge_requires_an_explicit_one_to_one_device_mapping() {
    let cloud = sandbox("A", 1, "codevisor-cloud");
    let mut f = Fixture::new(json!([cloud, sandbox("B", 2, "host"), machine("host", 3)])).await;
    f.reject("host", Some("box"));
    for invalid in [None, Some(""), Some(" "), Some(".."), Some("a/b")] {
        f.reject("A", invalid);
    }

    let attempt = f.start_route("A", Some("box"));
    f.reject("B", Some("box"));
    let (bridge, mut closed) = connection();
    assert!(matches!(f.remotes.finish(&attempt, Ok(bridge)),
        Some(AccountEvent::ConnectRemote {machine_id,..}) if machine_id == "A"));
    assert!(f.remotes.reconcile(&f.roster).is_empty());
    f.reject("A", None);
    f.reject("A", Some("another"));
    f.reject("B", Some("box"));
    let device = f.roster.registration("A").unwrap();
    assert!(
        matches!(f.remotes.select(device, Some("box"), |_| panic!("duplicate dial")),
        Some(Selection::Open(AccountEvent::ConnectRemote { machine_id,.. })) if machine_id == "A")
    );

    disconnected(f.change(sandbox("A", 1, "host")), &["A"]);
    assert_eq!(closed.try_recv(), Err(TryRecvError::Closed));
    f.reject("A", Some("box"));
    let next = f.start_route("B", Some("box"));
    f.roster.apply(Change::Remove("host".into()));
    disconnected(f.remotes.reconcile(&f.roster), &["B"]);
    assert!(f.roster.registration("B").is_none());
    assert!(f.remotes.finish(&next, Ok(connection().0)).is_none());
}

#[tokio::test]
async fn bot_connect_actions_are_limited_to_available_verified_standalone_devices() {
    let mut offline = machine("offline", 4);
    offline["online"] = json!(false);
    let mut f = Fixture::new(json!([
        machine("local", 1),
        machine("remote", 2),
        sandbox("guest", 3, "local"),
        offline,
        machine("changed", 5)
    ]))
    .await;
    let eligible = |f: &Fixture| {
        f.remotes
            .access(&f.roster, Some("local"))
            .unwrap()
            .connectable
    };
    assert_eq!(
        eligible(&f),
        ["changed".to_owned(), "remote".to_owned()].into()
    );
    f.change(machine("changed", 6));
    assert_eq!(eligible(&f), ["remote".to_owned()].into());
    f.remotes.pins = f.store.clone().reconcile(&f.roster, None).await;
    assert_eq!(eligible(&f), ["remote".to_owned()].into());
    let _stop = f.connected("remote");
    assert!(eligible(&f).is_empty());
}

#[tokio::test]
async fn access_tracks_verified_changes_including_hidden_sandboxes_and_excludes_the_local_server() {
    let mut f = Fixture::new(json!([
        machine("local", 1),
        machine("remote", 2),
        sandbox("box", 3, "local")
    ]))
    .await;
    let access = |f: &Fixture| f.remotes.access(&f.roster, Some("local")).unwrap();
    assert_eq!(access(&f).local_device_id.as_deref(), Some("local"));
    assert!(access(&f).changed_keys.is_empty());
    let keys = access(&f).verified_keys;
    assert_eq!(
        keys.keys().map(String::as_str).collect::<Vec<_>>(),
        ["box", "remote"]
    );
    assert_ne!(keys["box"], keys["remote"]);

    f.change(machine("local", 4));
    f.change(machine("remote", 5));
    f.change(sandbox("box", 6, "local"));
    assert!(access(&f).changed_keys.is_empty());
    assert!(access(&f).verified_keys.is_empty());
    f.reject("box", Some("sandbox"));
    f.remotes.pins = f.store.clone().reconcile(&f.roster, None).await;
    assert_eq!(
        access(&f).changed_keys,
        ["box".to_owned(), "remote".to_owned()].into()
    );
    f.reject("box", Some("sandbox"));
    let box_device = f.roster.registration("box").unwrap();
    let review = f.remotes.review(box_device).unwrap();
    f.remotes.pins = f.remotes.pins.as_ref().unwrap().confirm(review).await;
    assert_eq!(access(&f).changed_keys, ["remote".to_owned()].into());
    assert_ne!(access(&f).verified_keys["box"], keys["box"]);
    assert!(!access(&f).verified_keys.contains_key("remote"));
    f.reject("box", None);
    assert_eq!(
        f.start_route("box", Some("sandbox")).pin,
        machine("box", 6)["publicKey"]
    );
}

#[tokio::test]
async fn access_requires_a_live_enabled_endpoint_and_readable_trust_store() {
    let mut f = Fixture::new(json!([machine("A", 1)])).await;
    assert!(f.remotes.close().is_empty());
    assert!(f.remotes.access(&f.roster, None).is_none());
    f.remotes.configure(config("off", 7842));
    assert!(f.remotes.access(&f.roster, None).is_none());
    f.remotes.configure(config("on", 7842));
    assert!(f.remotes.access(&f.roster, None).is_some());
    f.remotes.pins = Err(crate::Problem::Network);
    assert!(f.remotes.access(&f.roster, None).is_none());
    f.reject("A", None);
}

#[tokio::test]
async fn checkout_labels_follow_the_verified_roster_even_while_offline() {
    let mut peer = machine("remote", 2);
    peer["online"] = json!(false);
    peer["icon"] = json!("laptopcomputer");
    let mut f = Fixture::new(json!([
        machine("local", 1),
        peer,
        sandbox("box", 3, "local")
    ]))
    .await;
    let labels = |f: &Fixture| f.remotes.access(&f.roster, Some("local")).unwrap().labels;
    let visible = labels(&f);
    assert_eq!(visible.len(), 2);
    assert_eq!(visible["remote"].name, "Machine remote");
    assert_eq!(visible["remote"].icon.as_deref(), Some("laptopcomputer"));
    assert_eq!(visible["remote"].server.as_deref(), Some("server-remote"));
    assert!(visible.contains_key("local"));
    peer["name"] = json!("New name");
    f.change(peer);
    assert_eq!(labels(&f)["remote"].name, "New name");
    f.change(machine("remote", 9));
    assert!(!labels(&f).contains_key("remote"));
}
