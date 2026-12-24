use super::*;
use crate::worktree::{
    Operation, WorktreeSetupFailure,
    tests::{JOB, completed, running},
};
use futures_util::{FutureExt as _, poll, stream};
use serde_json::{Value, json};
use std::{
    cell::Cell,
    future::{pending, ready},
    task::Poll,
};

fn client() -> Client {
    Client::new("http://localhost:0", None).unwrap()
}

fn machine() -> Machine {
    serde_json::from_value(json!({
        "id":"server", "machineId":"instance", "name":"Desktop", "platform":"darwin", "version":"1"
    }))
    .unwrap()
}

fn origin() -> Origin {
    Origin::new(&client(), machine()).unwrap()
}

fn frame(event: Value) -> Frame<Vec<u8>> {
    Frame::Data(serde_json::to_vec(&event).unwrap())
}

fn keepalive(id: u64) -> Frame<Vec<u8>> {
    frame(json!({"kind":"keepalive", "id":id, "serverId":"server"}))
}

fn log(id: u64) -> Value {
    json!({
        "kind":"worktree.setup", "id":id, "previousEventId":id-1, "serverId":"server", "subjectId":"WT",
        "payload":{"state":"log", "projectId":"P", "worktreeId":"Wt", "line":"Checking out"}
    })
}

fn created(id: u64) -> Value {
    json!({"kind":"worktree.created", "id":id, "serverId":"server", "subjectId":"WT",
        "payload":{"id":"wt","projectId":"P","serverId":"server","name":"lagoon-2","path":r"\\files\share\build #2"}})
}

fn failed(id: u64) -> Value {
    json!({"kind":"worktree.setup", "id":id, "serverId":"server", "subjectId":"wt",
        "payload":{"state":"failed", "worktreeId":"WT","projectId":"p","message":"Base unavailable"}})
}

#[tokio::test]
async fn the_final_event_supplies_the_checkout_or_git_failure_without_polling() {
    for event in [created(2), failed(2)] {
        let pin = OnceLock::new();
        let (tail, subscribed, mut rechecks) = Tail::new(JOB, &pin, |_| panic!("Unexpected log"));
        let (send, mut recv) = mpsc::channel(2);
        let mut frames = Some(stream::poll_fn(move |cx| recv.poll_recv(cx)));
        let events = tail.watch(|_| ready(Subscription::Open(origin(), frames.take().unwrap())));
        let mut requests = Vec::new();
        let status = JOB.follow(
            |request| {
                requests.push(request.operation);
                ready(Ok(running()))
            },
            &mut rechecks,
        );
        let result = {
            let prepare = drive(status, events, subscribed, pending());
            tokio::pin!(prepare);
            send.try_send(keepalive(0)).unwrap();
            assert!(poll!(&mut prepare).is_pending());
            send.try_send(frame(event.clone())).unwrap();
            prepare.now_or_never().expect("Missed a terminal event")
        };
        assert_eq!(requests, [Operation::Start]);
        if event["kind"] == "worktree.created" {
            let tree = result.unwrap();
            assert_eq!(tree.name, "lagoon-2");
            assert_eq!(tree.path, r"\\files\share\build #2");
        } else {
            let failure = result.unwrap_err();
            assert!(failure.is::<WorktreeSetupFailure>());
            assert_eq!(failure.to_string(), "Base unavailable");
        }
        assert!(send.is_closed());
    }
}

#[tokio::test]
async fn progress_and_unrelated_events_cannot_log_or_complete_a_send() {
    let mut frames = vec![Frame::Data(b"invalid".to_vec()), keepalive(0)];
    let mut id = 1;
    for (mut event, field, value) in [
        (log(1), "/serverId", json!("other")),
        (log(1), "/serverId", Value::Null),
        (log(1), "/kind", json!("project.setup")),
        (log(1), "/subjectId", json!("session")),
        (log(1), "/payload/worktreeId", json!("other")),
        (log(1), "/payload/projectId", json!("another")),
        (log(1), "/payload/projectId", Value::Null),
        (log(1), "/payload/worktreeId", Value::Null),
        (log(1), "/payload/line", json!(1)),
        (log(1), "/payload/state", json!("completed")),
        (log(1), "/payload/state", json!("started")),
        (failed(1), "/subjectId", json!("other")),
        (failed(1), "/payload/projectId", json!("another")),
        (failed(1), "/payload/worktreeId", json!("other")),
        (failed(1), "/serverId", json!("other")),
        (failed(1), "/kind", json!("project.setup")),
        (created(1), "/payload/id", json!("other")),
        (created(1), "/payload/projectId", json!("another")),
        (created(1), "/payload/serverId", json!("other")),
        (created(1), "/serverId", json!("other")),
    ] {
        *event.pointer_mut(field).unwrap() = value;
        event["id"] = json!(id);
        event.as_object_mut().unwrap().remove("previousEventId");
        frames.push(frame(event));
        id += 1;
    }
    let mut valid = log(id);
    valid.as_object_mut().unwrap().remove("previousEventId");
    valid["payload"]["stream"] = json!("stderr");
    valid["payload"]["line"] = json!("  Retrying…  ");
    frames.extend([frame(valid), Frame::Closed]);

    let mut logs = Vec::new();
    let pin = OnceLock::new();
    let (tail, _ready, mut checks) = Tail::new(JOB, &pin, |entry| logs.push(entry));
    let mut source = Some(stream::iter(frames));
    let result = tail
        .watch(|_| ready(Subscription::Open(origin(), source.take().unwrap())))
        .await;
    assert!(result.is_none());
    assert!(checks.recv().await.is_none());
    assert_eq!(logs.len(), 1);
    assert_eq!(logs[0].stream, "stderr");
    assert_eq!(logs[0].line, "  Retrying…  ");
}

#[tokio::test]
async fn recovery_resumes_the_global_cursor_and_a_snapshot_keeps_repeated_lines_distinct() {
    let mut script = [
        vec![
            keepalive(0),
            frame(log(41)),
            frame(log(41)),
            frame(
                json!({"id":42, "previousEventId":41, "serverId":"server","kind":"session.output"}),
            ),
            Frame::Lost,
        ],
        vec![
            frame(log(41)),
            frame(log(43)),
            frame(json!({"id":50, "kind":"snapshot_required", "serverId":"server"})),
        ],
        vec![
            keepalive(0),
            frame(log(43)),
            frame(log(55)),
            frame(created(56)),
        ],
    ]
    .into_iter();
    let pin = OnceLock::new();
    let source = origin();
    let mut cursors = Vec::new();
    let mut logs = Vec::new();
    let (tail, _ready, mut checks) = Tail::new(JOB, &pin, |entry| logs.push(entry));
    let result = tail
        .watch(|since| {
            cursors.push(since);
            ready(Subscription::Open(
                source.clone(),
                stream::iter(script.next().unwrap()),
            ))
        })
        .await
        .unwrap()
        .unwrap();

    assert_eq!(result.name, "lagoon-2");
    assert_eq!(cursors, [None, Some(42), None]);
    assert_eq!(checks.recv().await, Some(()));
    assert_eq!(checks.recv().await, None);
    assert_eq!(logs.len(), 4);
    assert_eq!(logs[0].stream, "stdout");
    assert_eq!(logs[0].line, "Checking out");
    assert!(logs[0] == logs[1] && logs[1] == logs[3]);
    assert_eq!(logs[2].stream, "stderr");
    assert_eq!(logs[2].line, "… some output was skipped");
}

#[tokio::test]
async fn readiness_or_the_deadline_releases_start_and_drop_stops_both_futures() {
    for deadline_first in [false, true] {
        let pin = OnceLock::new();
        let logged = Cell::new(0);
        let (tail, subscribed, _checks) = Tail::new(JOB, &pin, |_| logged.set(logged.get() + 1));
        let (send, mut recv) = mpsc::channel(2);
        let mut frames = Some(stream::poll_fn(move |cx| recv.poll_recv(cx)));
        let events = tail.watch(|_| ready(Subscription::Open(origin(), frames.take().unwrap())));

        let started = Cell::new(false);
        let (response, waiting) = oneshot::channel();
        let status = async {
            started.set(true);
            waiting.await.unwrap()
        };
        let (expire, deadline) = oneshot::channel();
        let mut prepare = Box::pin(drive(status, events, subscribed, async {
            deadline.await.unwrap()
        }));

        assert!(poll!(&mut prepare).is_pending());
        assert!(!started.get());
        if deadline_first {
            expire.send(()).unwrap();
        } else {
            send.try_send(keepalive(0)).unwrap();
        }
        assert!(poll!(&mut prepare).is_pending());
        assert!(started.get());
        send.try_send(frame(log(3))).unwrap();
        assert!(poll!(&mut prepare).is_pending());
        assert_eq!(logged.get(), 1);
        drop(prepare);
        assert!(send.is_closed());
        assert!(response.is_closed());
    }
}

#[tokio::test]
async fn exhausting_restarts_leaves_polling_active_and_reports_lost_output_once() {
    for connected in [false, true] {
        let pin = OnceLock::new();
        let mut logs = Vec::new();
        let (tail, subscribed, mut rechecks) = Tail::new(JOB, &pin, |entry| logs.push(entry));
        let mut connections = 0;
        let events = tail.watch(|_| {
            connections += 1;
            ready(if connected && connections == 1 {
                Subscription::Open(origin(), stream::iter([frame(log(1)), Frame::Lost]))
            } else {
                Subscription::Unavailable
            })
        });
        let mut operations = Vec::new();
        let status = JOB.follow(
            |request| {
                operations.push(request.operation);
                ready(Ok(if request.operation == Operation::Start {
                    running()
                } else {
                    completed()
                }))
            },
            &mut rechecks,
        );
        let result = drive(status, events, subscribed, pending())
            .now_or_never()
            .expect("Losing the subscription should trigger a recheck")
            .unwrap();
        assert_eq!(result.name, "lagoon");
        assert_eq!(connections, 4);
        assert_eq!(operations, [Operation::Start, Operation::Status]);
        if connected {
            assert_eq!(logs.len(), 2);
            assert_eq!(logs[1].line, "… some output was skipped");
        } else {
            assert!(logs.is_empty());
        }
    }
}

#[tokio::test]
async fn long_unicode_output_is_bounded_without_losing_blank_lines() {
    let pin = OnceLock::new();
    let mut logs = Vec::new();
    let (tail, _ready, _checks) = Tail::new(JOB, &pin, |entry| logs.push(entry));
    let mut long = log(1);
    long["payload"]["line"] = json!("界".repeat(9_000));
    let mut blank = log(2);
    blank["payload"]["line"] = json!("");
    let mut frames = Some(stream::iter([frame(long), frame(blank), Frame::Closed]));
    let result = tail
        .watch(|_| ready(Subscription::Open(origin(), frames.take().unwrap())))
        .await;
    assert!(result.is_none());
    assert_eq!(logs.len(), 2);
    assert_eq!(logs[0].line.chars().count(), 8192);
    assert!(logs[0].line.chars().all(|ch| ch == '界'));
    assert!(logs[1].line.is_empty());
}

#[tokio::test]
async fn a_busy_log_stream_neither_triggers_nor_starves_status_requests() {
    let pin = OnceLock::new();
    let logged = Cell::new(0);
    let (tail, subscribed, mut rechecks) = Tail::new(JOB, &pin, |_| logged.set(logged.get() + 1));
    let recheck = tail.recheck.clone();
    let burst = stream::iter((1..=512).map(|id| frame(log(id))));
    let mut source = Some(burst.chain(stream::pending()));
    let events = tail.watch(|_| ready(Subscription::Open(origin(), source.take().unwrap())));
    let status = JOB.follow(
        |request| {
            ready(Ok(match request.operation {
                Operation::Start => running(),
                Operation::Status => completed(),
                Operation::Create => panic!("Unexpected synchronous creation"),
            }))
        },
        &mut rechecks,
    );
    let prepare = drive(status, events, subscribed, pending());
    tokio::pin!(prepare);
    assert!(poll!(&mut prepare).is_pending());
    assert!(logged.get() > 0);
    recheck.try_send(()).unwrap();
    let Poll::Ready(Ok(tree)) = poll!(&mut prepare) else {
        panic!("Output delayed a ready status check")
    };
    assert_eq!(tree.name, "lagoon");
    assert!(logged.get() < 512);
}

#[tokio::test]
async fn a_gap_or_missed_heartbeat_cannot_skip_a_terminal_event_during_a_status_request() {
    for gap in [frame(log(8)), keepalive(7)] {
        let pin = OnceLock::new();
        let (tail, subscribed, mut rechecks) =
            Tail::new(JOB, &pin, |_| panic!("Out-of-order output"));
        let (send, recv) = mpsc::channel(3);
        let mut first = Some(recv);
        let (resume, resumed) = mpsc::channel(1);
        let mut second = Some(resumed);
        let source = origin();
        let events = tail.watch(|since| {
            let mut input = match since {
                None => first.take().unwrap(),
                Some(5) => second.take().unwrap(),
                _ => panic!("Unexpected recovery cursor"),
            };
            ready(Subscription::Open(
                source.clone(),
                stream::poll_fn(move |cx| input.poll_recv(cx)),
            ))
        });
        let polling = &Cell::new(false);
        let status = JOB.follow(
            |request| async move {
                if request.operation == Operation::Start {
                    return Ok(running());
                }
                polling.set(true);
                pending().await
            },
            &mut rechecks,
        );
        let prepare = drive(status, events, subscribed, pending());
        tokio::pin!(prepare);
        send.try_send(keepalive(0)).unwrap();
        send.try_send(frame(
            json!({"id":5,"kind":"session.output","serverId":"server"}),
        ))
        .unwrap();
        send.try_send(gap).unwrap();
        assert!(poll!(&mut prepare).is_pending());
        assert!(polling.get());
        resume.try_send(frame(failed(6))).unwrap();
        let result = prepare.now_or_never().expect("Failed setup is terminal");
        assert!(result.unwrap_err().is::<WorktreeSetupFailure>());
    }
}

#[tokio::test]
async fn reconnecting_cannot_switch_connection_server_or_installation() {
    let first = origin();
    for changed in [
        origin(),
        Origin {
            server: "other".into(),
            ..first.clone()
        },
        Origin {
            instance: "replacement".into(),
            ..first.clone()
        },
    ] {
        let mut script = [
            (
                first.clone(),
                vec![keepalive(0), frame(log(1)), Frame::Lost],
            ),
            (changed, vec![frame(log(2)), frame(created(3))]),
        ]
        .into_iter();
        let pin = OnceLock::new();
        let mut count = 0;
        let (tail, _ready, _checks) = Tail::new(JOB, &pin, |_| count += 1);
        let result = tail
            .watch(|_| {
                let (source, frames) = script.next().unwrap();
                ready(Subscription::Open(source, stream::iter(frames)))
            })
            .await;
        let failure = result.unwrap().unwrap_err();
        assert!(!failure.is::<WorktreeSetupFailure>());
        assert_eq!(count, 1);
    }
}

#[test]
fn the_bound_machine_must_match_the_socket_and_completed_checkout() {
    let local = client();
    local.bind_local(&machine()).unwrap();
    let mut other = machine();
    other.machine_id = Some("replacement".into());
    assert!(Origin::new(&local, other).is_none());

    let pin = Origin::new(&local, machine()).unwrap();
    let mut setup = completed();
    assert!(pin.validate(&local.clone(), &setup).is_ok());
    assert!(pin.validate(&client(), &setup).is_err());
    let State::Completed { worktree } = &mut setup.state else {
        unreachable!()
    };
    worktree.server_id = Some("other".into());
    assert!(pin.validate(&local, &setup).is_err());
}
