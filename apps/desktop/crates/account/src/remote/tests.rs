use super::*;
use crate::{
    links::Origin,
    pins::Store,
    roster::Change,
    test_support::{identity, machine, roster},
};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::sync::oneshot::{self, error::TryRecvError};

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
        let machine = self.roster.get(id).unwrap();
        let mut work = None;
        assert!(
            self.remotes
                .select(machine, |attempt| {
                    work = Some(attempt);
                    Task::ready(())
                })
                .is_none()
        );
        work.expect("machine should be selectable")
    }

    fn connected(&mut self, id: &str) -> oneshot::Receiver<()> {
        let attempt = self.start(id);
        let (client, stop) = connection();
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
    let (lease, stop) = oneshot::channel();
    let connection =
        Connection::new("http://127.0.0.1:4321", "bridge-only".to_owned(), lease).unwrap();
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
            .select(machine_a, |_| panic!("duplicate dial"))
            .is_none()
    );
    let (connection, mut first) = connection();
    let opened = f.remotes.finish(&attempt, Ok(connection)).unwrap();
    let selected = f
        .remotes
        .select(machine_a, |_| panic!("unexpected redial"))
        .unwrap();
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
            .select(f.roster.get("A").unwrap(), |_| panic!("offline dial"))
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
            .select(current, |_| panic!("unverified dial"))
            .is_none()
    );
    f.remotes.pins = f.store.clone().reconcile(&f.roster, None).await;
    assert_eq!(f.remotes.status(current), Status::KeyChanged);
    assert!(
        f.remotes
            .select(current, |_| panic!("untrusted dial"))
            .is_none()
    );
    let review = f.remotes.review(current).unwrap();
    f.remotes.pins = f.remotes.pins.as_ref().unwrap().confirm(review).await;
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
    assert!(f.change(replacement).is_empty());
    assert!(f.change(initial).is_empty());
    let current = f.start("A");
    let (late, mut closed) = connection();
    assert!(f.remotes.finish(&stale, Ok(late)).is_none());
    assert_eq!(closed.try_recv(), Err(TryRecvError::Closed));
    assert!(
        f.remotes
            .finish(&current, Err(anyhow::anyhow!("transport error")))
            .is_none()
    );
    assert_eq!(f.remotes.status(f.roster.get("A").unwrap()), Status::Retry);
    let retry = f.start("A");
    assert!(f.remotes.close().is_empty());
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
                .select(target, |_| panic!("unapproved route"))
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
            .select(f.roster.get("B").unwrap(), |_| panic!(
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
    assert!(f.remotes.reconcile(&f.roster).is_empty());
    assert!(f.remotes.finish(&stale, Ok(connection().0)).is_none());
    assert!(
        f.remotes
            .select(f.roster.get("A").unwrap(), |_| panic!("tunnel disabled"))
            .is_none()
    );
}
