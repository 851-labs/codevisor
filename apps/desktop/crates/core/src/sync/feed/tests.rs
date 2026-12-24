mod runner;

use super::*;
use Step::*;
use futures_util::stream::{self, BoxStream};
use serde_json::json;
use std::{cell::RefCell, collections::VecDeque};

#[tokio::test]
async fn an_incomplete_pin_never_contacts_the_server() {
    for (id, instance) in [("", Some("first")), ("server", None), ("server", Some(" "))] {
        let mut expected = info();
        expected["id"] = json!(id);
        expected["machineId"] = json!(instance);
        let (mut feed, task) = script(expected, []);
        task.await;
        rejected(&mut feed).await;
    }
}

#[tokio::test]
async fn a_different_or_unidentified_server_never_gets_a_navigation_request() {
    for actual in [
        json!({"id":"other","machineId":"first"}),
        json!({"id":"server","machineId":"second"}),
        json!({"id":"server"}),
        json!({"machineId":"first"}),
        json!({"id":"server","machineId":false}),
    ] {
        let (mut feed, task) = script(info(), [Info(actual)]);
        feed.reload.try_send(()).unwrap();
        task.await;
        rejected(&mut feed).await;
    }
}

#[tokio::test]
async fn switching_instances_during_navigation_discards_the_snapshot_without_opening_a_socket() {
    let (mut feed, task) = script(info(), [Info(info()), Snapshot(8), Info(replacement())]);
    task.await;
    rejected(&mut feed).await;
}

#[tokio::test]
async fn switching_instances_during_the_upgrade_cannot_forward_buffered_frames() {
    let frame = json!({"id":9, "serverId":"server", "kind":"bot.updated"});
    let (mut feed, task) = script(
        info(),
        [
            Info(info()),
            Snapshot(8),
            Info(info()),
            Open(8, vec![frame]),
            Info(replacement()),
        ],
    );
    task.await;
    snapshot(&mut feed, 8).await;
    rejected(&mut feed).await;
}

#[tokio::test]
async fn a_foreign_delta_closes_reloads_even_when_both_queues_are_full() {
    let bot = json!({"id":9, "serverId":"server", "kind":"bot.updated"});
    let delta = json!({
        "id":10, "serverId":"other", "kind":"navigation.changed", "previousEventId":9,
        "payload":{
            "eventCursor":10,"projects":[],"workspaces":[],"sessions":[],"panes":[],
            "checkouts":[],"deleted":[{"table":"sessions","id":"chat"}]
        }
    });
    let (mut feed, task) = script(
        info(),
        [
            Info(info()),
            Snapshot(8),
            Info(info()),
            Open(8, vec![bot, delta]),
            Info(info()),
        ],
    );
    feed.reload.try_send(()).unwrap();
    let observe = async {
        feed.reload.closed().await;
        assert_eq!(feed.updates.capacity(), 0);
        snapshot(&mut feed, 8).await;
        assert!(matches!(feed.updates.recv().await, Some(Update::Bots)));
        rejected(&mut feed).await;
    };
    tokio::join!(task, observe);
}

#[tokio::test]
async fn feature_changes_refresh_only_verified_info_without_reloading_navigation() {
    let mut current = info();
    current["features"] = json!(["screen-sharing-v1"]);
    let change = json!({"kind":"server.features.updated","serverId":"server","id":9,"payload":{}});
    let (mut feed, task) = script(
        info(),
        [
            Info(info()),
            Snapshot(8),
            Info(info()),
            Open(
                8,
                vec![
                    change.clone(),
                    change,
                    json!({"kind":"bot.updated","id":10,"serverId":"server"}),
                ],
            ),
            Info(info()),
            Info(current),
        ],
    );
    let observe = async {
        snapshot(&mut feed, 8).await;
        assert!(
            matches!(feed.updates.recv().await,Some(Update::Machine(status)) if status.supports("screen-sharing-v1"))
        );
        assert!(matches!(feed.updates.recv().await, Some(Update::Bots)));
        drop(feed);
    };
    tokio::join!(task, observe);
}

#[tokio::test]
async fn a_second_sharing_change_discards_the_in_flight_answer_and_checks_again() {
    let changes = (2..=3)
        .map(|id| {
            json!({
                "kind":"server.features.updated","serverId":"server","id":id,"payload":{}
            })
        })
        .collect();
    let mut obsolete = info();
    obsolete["features"] = json!(["screen-sharing-v1"]);
    let (mut feed, task) = script(
        info(),
        [
            Info(info()),
            Snapshot(1),
            Info(info()),
            Open(1, changes),
            Info(info()),
            DelayedInfo(obsolete),
            Info(info()),
        ],
    );
    let observe = async {
        snapshot(&mut feed, 1).await;
        let Some(Update::Machine(machine)) = feed.updates.recv().await else {
            panic!()
        };
        assert!(!machine.supports("screen-sharing-v1"));
        drop(feed);
    };
    tokio::join!(task, observe);
}

#[tokio::test]
async fn an_identity_change_during_feature_refresh_retires_the_feed() {
    let change = json!({"kind":"server.features.updated","serverId":"server","id":9,"payload":{}});
    let (mut feed, task) = script(
        info(),
        [
            Info(info()),
            Snapshot(8),
            Info(info()),
            Open(8, vec![change]),
            Info(info()),
            Info(replacement()),
        ],
    );
    task.await;
    snapshot(&mut feed, 8).await;
    rejected(&mut feed).await;
}

#[tokio::test]
async fn a_live_reload_checks_the_original_pin_before_fetching_navigation_again() {
    let (mut feed, task) = script(
        info(),
        [
            Info(info()),
            Snapshot(8),
            Info(info()),
            Open(8, vec![]),
            Info(info()),
            Info(replacement()),
        ],
    );
    let observe = async {
        snapshot(&mut feed, 8).await;
        feed.reload.send(()).await.unwrap();
        rejected(&mut feed).await;
    };
    tokio::join!(task, observe);
}

#[tokio::test]
async fn recovery_invalidates_both_plugin_views_and_keeps_the_original_identity() {
    let reset = json!({"id":12, "serverId":"server", "kind":"snapshot_required"});
    let subscription = json!({
        "id":13, "serverId":"server", "kind":"plugin.subscriptions.updated",
        "previousEventId":12, "payload":{"sessionId":"chat"}
    });
    let missed = json!({"id":14, "serverId":"server", "kind":"keepalive"});
    let (mut feed, task) = script(
        info(),
        [
            Info(info()),
            Snapshot(8),
            Info(info()),
            Open(8, vec![reset]),
            Info(info()),
            Info(info()),
            Snapshot(12),
            Info(info()),
            Open(12, vec![subscription, missed]),
            Info(info()),
            Info(replacement()),
        ],
    );

    let observe = async {
        snapshot(&mut feed, 8).await;
        assert!(matches!(
            feed.updates.recv().await,
            Some(Update::Offline(_))
        ));
        feed.reload.send(()).await.unwrap();

        snapshot(&mut feed, 12).await;
        assert!(matches!(
            feed.updates.recv().await,
            Some(Update::PluginSubscriptions { session_id: Some(id) }) if id == "chat"
        ));
        assert!(matches!(
            feed.updates.recv().await,
            Some(Update::Offline(_))
        ));
        feed.reload.send(()).await.unwrap();
        rejected(&mut feed).await;
    };
    tokio::join!(task, observe);
}

async fn snapshot(feed: &mut Feed, cursor: u64) {
    assert!(matches!(
        feed.updates.recv().await,
        Some(Update::Snapshot(machine, nav))
            if machine.machine_id.as_deref() == Some("first") && nav.event_cursor == cursor
    ));
    assert!(matches!(
        feed.updates.recv().await,
        Some(Update::Mcp { id: None })
    ));
    assert!(matches!(
        feed.updates.recv().await,
        Some(Update::PluginSubscriptions { session_id: None })
    ));
}

async fn rejected(feed: &mut Feed) {
    assert!(matches!(
        feed.updates.recv().await,
        Some(Update::IdentityMismatch)
    ));
    assert!(feed.reload.is_closed());
    assert!(feed.updates.recv().await.is_none());
}

fn info() -> Value {
    json!({"id":"server", "machineId":"first", "name":"Desk", "platform":"linux", "version":"1"})
}

fn replacement() -> Value {
    let mut value = info();
    value["machineId"] = json!("second");
    value
}

enum Step {
    Info(Value),
    DelayedInfo(Value),
    Snapshot(u64),
    Pause(Value),
    Data(Value),
    Open(u64, Vec<Value>),
}

struct Script(RefCell<VecDeque<Step>>, watch::Sender<UpdatePause>);

fn script<const N: usize>(expected: Value, steps: [Step; N]) -> (Feed, impl Future<Output = ()>) {
    let expected: Machine = serde_json::from_value(expected).unwrap();
    script_with_identity(Identity::server(&expected, None), steps)
}

fn script_with_identity<const N: usize>(
    expected: Option<Identity>,
    steps: [Step; N],
) -> (Feed, impl Future<Output = ()>) {
    let (tx, updates) = mpsc::channel(4);
    let (reload, reloads) = mpsc::channel(1);
    let task = run(
        Script(RefCell::new(steps.into()), watch::Sender::default()),
        expected,
        tx,
        reloads,
    );
    (Feed { updates, reload }, task)
}

impl Source for Script {
    type Socket = BoxStream<'static, Frame>;

    fn pauses(&self) -> &watch::Sender<UpdatePause> {
        &self.1
    }

    async fn read_pause(&self) -> Option<UpdatePause> {
        if !matches!(self.0.borrow().front(), Some(Pause(_))) {
            return None;
        }
        let Some(Pause(value)) = self.0.borrow_mut().pop_front() else {
            unreachable!()
        };
        serde_json::from_value(value).ok()
    }

    async fn info(&self) -> Result<Value> {
        let step = self.0.borrow_mut().pop_front();
        match step {
            Some(Info(value)) => Ok(value),
            Some(DelayedInfo(value)) => {
                tokio::task::yield_now().await;
                Ok(value)
            }
            _ => panic!("Unexpected info request"),
        }
    }

    async fn navigation(&self) -> Result<Navigation> {
        match self.0.borrow_mut().pop_front() {
            Some(Data(data)) => Ok(serde_json::from_value(data)?),
            Some(Snapshot(event_cursor)) => Ok(Navigation {
                event_cursor,
                ..Navigation::default()
            }),
            _ => panic!("Unexpected navigation request"),
        }
    }

    async fn events(&self, cursor: u64) -> Result<Self::Socket> {
        let Some(Open(since, frames)) = self.0.borrow_mut().pop_front() else {
            panic!("Unexpected socket connection")
        };
        assert_eq!(cursor, since);
        let frames = frames
            .into_iter()
            .map(|frame| Ok(Message::Text(frame.to_string().into())));
        Ok(stream::iter(frames).chain(stream::pending()).boxed())
    }
}

#[tokio::test]
async fn only_verified_snapshots_can_release_a_missed_pause_event() {
    for (status, actual, retry, held) in [
        (json!({"state":"idle","remaining":0}), info(), false, false),
        (json!(null), info(), true, true),
        (
            json!({"state":"idle","remaining":0}),
            replacement(),
            false,
            true,
        ),
    ] {
        let machine = serde_json::from_value(info()).unwrap();
        let expected = Identity::server(&machine, None).unwrap();
        let source = Script(
            RefCell::new([Info(info()), Snapshot(6), Pause(status), Info(actual)].into()),
            watch::Sender::default(),
        );
        serde_json::from_value::<UpdatePause>(json!({"state":"drained","remaining":0}))
            .unwrap()
            .publish(source.pauses());
        let (tx, _rx) = mpsc::channel(4);
        let result = publish_snapshot(&source, &expected, &tx).await;
        if held && !retry {
            assert!(result.unwrap_err().is::<IdentityMismatch>());
        } else {
            assert_eq!(result.unwrap(), (6, retry));
        }
        assert_eq!(source.pauses().borrow().active(), held);
    }
}

#[tokio::test]
async fn a_live_resume_supersedes_recovery_and_ignores_late_and_foreign_frames() {
    let machine = serde_json::from_value(info()).unwrap();
    let expected = Identity::server(&machine, None).unwrap();
    let scope = json!({"state":"drained","remaining":0});
    let frames = vec![
        json!({"id":7,"kind":"restart.drain.updated","serverId":"server","payload":{"state":"idle","remaining":0}}),
        json!({"id":6,"kind":"restart.drain.updated","serverId":"server","payload":scope}),
        json!({"id":8,"kind":"restart.drain.updated","serverId":"other","payload":scope}),
    ];
    let source = Script(
        RefCell::new(
            [
                Info(info()),
                Snapshot(6),
                Pause(json!(null)),
                Info(info()),
                Open(6, frames),
                Info(info()),
            ]
            .into(),
        ),
        watch::Sender::default(),
    );
    serde_json::from_value::<UpdatePause>(scope)
        .unwrap()
        .publish(source.pauses());
    let (tx, _rx) = mpsc::channel(4);
    let result = follow(&source, &expected, &tx).await.unwrap_err();
    assert!(result.is::<IdentityMismatch>());
    assert!(!source.pauses().borrow().active());
}
