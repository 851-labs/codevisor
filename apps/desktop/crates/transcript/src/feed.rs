mod activity;
#[cfg(test)]
mod bot_tests;
mod conversation;
mod live;
pub use live::{ModelFallback, QueueUpdate, SessionProgress};
mod requests;
mod runner;
mod source;
pub(crate) use source::{Source, Subscription};
#[cfg(test)]
mod subagent_tests;
mod summary;
pub use summary::SessionSummaryUpdate;

use crate::{
    api::{Api, Details, Page},
    bot_history, cache,
    model::{History, Key},
    subagent::{self, Mirror, OpenSubagent},
    tool::Tool,
};
use anyhow::{Result, ensure};
use async_channel::{Receiver, Sender};
use desktop_core::Socket;
use futures_util::{SinkExt, StreamExt, future::BoxFuture, stream::FuturesUnordered};
use serde::Deserialize;
use serde_json::Value;
use std::{sync::Arc, time::Duration};
use tokio::time::{Instant, sleep, sleep_until, timeout};
use tokio_tungstenite::tungstenite::Message;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Request {
    Refresh,
    Log(crate::api::Resource),
    Body(crate::api::Resource),
    Older(String),
    EarlierActivity(String),
    Details(String, String),
    Tool(String, Key, u64),
    AgentInput(String, Key, u64),
}

pub(crate) enum Update {
    History(History),
    Latest(History, cache::Snapshot),
    ForgetSnapshot(cache::Revocation),
    ResetHistory(History),
    Conversation(History, Box<bot_history::Log>, Option<cache::Snapshot>),
    Thread(Option<Arc<crate::bot_thread::Details>>),
    Subagent(subagent::Update),
    RefreshSession,
    Queue(Box<QueueUpdate>),
    Progress(SessionProgress),
    ModelFallback(Box<ModelFallback>),
    SessionSummary(Box<SessionSummaryUpdate>),
    Connection(Option<String>),
    Finished(Request, Option<String>),
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    id: u64,
    #[serde(default)]
    subject_id: String,
    previous_event_id: Option<u64>,
    #[serde(flatten)]
    envelope: serde_json::Map<String, Value>,
    kind: String,
    payload: Value,
}

enum Loaded {
    Older(Page),
    Conversation(String, bot_history::Page),
    Log(Arc<crate::output::Output>),
    Details(Details),
    Body(String),
    Tool(Arc<Tool>),
}

#[derive(Default)]
struct Session {
    history: History,
    capture: bool,
    preview: Option<cache::Snapshot>,
    bot: Option<bot_history::Log>,
    mirror: Option<Mirror>,
    cursor: u64,
    changed: bool,
    refresh: bool,
    chat_connection: Option<desktop_core::ConnectionId>,
    summary: Option<Box<SessionSummaryUpdate>>,
    progress: Option<SessionProgress>,
    snapshot: bool,
}

impl Session {
    fn apply(&mut self, event: Event) -> Result<()> {
        if event.kind == "snapshot_required"
            || (event.kind == "keepalive" && event.id != self.cursor)
        {
            self.snapshot = true;
            self.refresh = true;
            return Ok(());
        }
        if event.id <= self.cursor {
            return Ok(());
        }
        ensure!(
            event.previous_event_id.unwrap_or(event.id - 1) == self.cursor,
            "Missing session event"
        );
        if self.apply_conversation(&event)? {
            self.cursor = event.id;
            return Ok(());
        }
        let id = event.id;
        let p = &event.payload;
        let kind = p["sessionUpdate"].as_str().unwrap_or_default();
        let streaming = matches!(
            kind,
            "agent_message_patch"
                | "tool_call"
                | "tool_call_update"
                | "agent_thought_chunk"
                | "context_compaction"
        );
        if streaming {
            if self.mirror.is_some() && !subagent::includes(p) {
                self.cursor = event.id;
                return Ok(());
            }
            let turn = p["chatItemId"]
                .as_str()
                .and_then(|id| self.history.turn_mut(id));
            if let Some(turn) = turn {
                turn.live(event.id, p)?;
                self.changed = true;
            } else {
                self.snapshot = true;
            }
        } else {
            if self.mirror.is_none() {
                self.changed |= self.history.apply_account_event(&event.kind, p);
            }
            if let Some(tasks) = p.get("backgroundTasks") {
                let active = subagent::ActiveAgents::deserialize(tasks)?;
                self.changed |= self.history.active_agents != active;
                self.history.active_agents = active;
            }
            self.changed |= self.history.apply_interaction(event.id, p);
            self.snapshot = matches!(
                event.kind.as_str(),
                "session.error" | "project.setup" | "worktree.setup" | "sandbox.setup"
            ) || p.get("turnState").is_some()
                || p.get("stopReason").is_some()
                || p.get("role").is_some()
                || matches!(
                    kind,
                    "question"
                        | "question_resolved"
                        | "plan_document"
                        | "plugin_setup"
                        | "assistant_message_finalized"
                        | "assistant_text_rewritten"
                        | "agent_message_chunk"
                );
            self.request_refresh(event);
        }
        self.cursor = id;
        Ok(())
    }
}

type Job = BoxFuture<'static, (Request, Result<Loaded>)>;
type Connection = BoxFuture<'static, Result<(Socket, Event)>>;

fn connect(api: Api, cursor: u64, delay: Duration) -> Connection {
    Box::pin(async move {
        if !delay.is_zero() {
            sleep(delay).await;
        }
        let socket = api.client.socket(&api.socket_path(cursor)).await?;
        receive(socket).await
    })
}

fn receive(mut socket: Socket) -> Connection {
    Box::pin(async move {
        let bytes = next_frame(&mut socket).await?.into_data();
        Ok((socket, serde_json::from_slice(&bytes)?))
    })
}

pub(crate) async fn next_frame(socket: &mut Socket) -> Result<Message> {
    loop {
        let message = timeout(Duration::from_secs(55), socket.next())
            .await?
            .ok_or_else(|| anyhow::anyhow!("Session disconnected"))??;
        match message {
            Message::Text(_) | Message::Binary(_) => return Ok(message),
            Message::Ping(_) => socket.flush().await?,
            Message::Close(_) => anyhow::bail!("Session disconnected"),
            _ => continue,
        }
    }
}

async fn run(
    api: Api,
    rx: Receiver<Request>,
    tx: Sender<Update>,
    mut session: Session,
) -> Result<()> {
    const FLUSH_INTERVAL: Duration = Duration::from_millis(32);
    let mut jobs = FuturesUnordered::<Job>::new();
    let mut failures = 0;
    let mut offline = false;
    let is_runner = api.client.is_runner() && session.bot.is_none();
    loop {
        let page = match session.latest(&api).await {
            Ok(page) => page,
            Err(error) => {
                tx.send(session.load_failure(error)).await?;
                offline = true;
                session.refresh |= is_runner;
                sleep(backoff(&mut failures)).await;
                continue;
            }
        };
        let mut replay = if is_runner {
            Some(runner::Replay::start(&mut session, page, &mut jobs, &tx).await?)
        } else {
            session.install(page);
            None
        };
        session.publish(&tx).await?;
        let mut live = session
            .chat_connection
            .map(|connection| live::Live::new(connection, session.cursor));
        let mut connection = connect(api.clone(), session.cursor, Duration::ZERO);
        let mut flush = Instant::now();
        loop {
            if let Some(request) = session.mirror.as_mut().and_then(Mirror::take_request) {
                jobs.push(session.request(api.clone(), request));
            }
            let pending = session.changed
                || session.refresh
                || session.summary.is_some()
                || session.progress.is_some()
                || replay.as_ref().is_some_and(runner::Replay::pending);
            tokio::select! {
                command=rx.recv()=>{
                    let Ok(request)=command else {return Ok(())};
                    if request==Request::Refresh {break}
                    jobs.push(session.request(api.clone(),request));
                }
                Some((request,result))=jobs.next()=>{
                    let error=session.finish(&request,result).err().map(|e|e.to_string());
                    session.publish(&tx).await?;
                    if session.mirror.is_none() || matches!(request, Request::Tool(..)) {
                        tx.send(Update::Finished(request,error)).await?;
                    }
                }
                result=&mut connection=>{
                    let (socket,event)=match result {
                        Ok(pair)=>pair,
                        Err(_)=>{
                            if !offline {
                                tx.send(Update::Connection(Some("Reconnecting…".into()))).await?;
                                offline=true;
                                session.refresh |= is_runner || session.summary.is_some();
                            }
                            if session.bot.is_some() || is_runner {
                                session.refresh |= session.bot.is_some();
                                sleep(backoff(&mut failures)).await;
                                break;
                            }
                            let since=live.as_ref().map_or(session.cursor,|state|state.received);
                            connection=connect(api.clone(),since,backoff(&mut failures));
                            continue
                        }
                    };
                    if !event.subject_id.eq_ignore_ascii_case(&api.session) {
                        connection=receive(socket);
                        continue
                    }
                    if let Some(expected)=api.client.verified_server_id()
                        && live.is_some()
                        && let Some(actual)=event.envelope.get("serverId")
                        && actual.as_str()!=Some(expected) {
                        tx.send(Update::Connection(Some("This chat belongs to a different machine. Reconnect to continue.".into()))).await?;
                        return Ok(())
                    }
                    if (is_runner||live.is_some()) && !pending {
                        flush = Instant::now() + FLUSH_INTERVAL;
                    }
                    if offline {
                        tx.send(Update::Connection(None)).await?;
                        offline=false;
                        session.refresh |= !is_runner;
                    }
                    failures=0;
                    let applied = if let Some(replay)=&mut replay {
                        replay.apply(&mut session,event)
                    } else if let Some(live)=&mut live {
                        live.apply(&mut session,&api,event,&tx).await
                    } else {
                        session.apply_server(&api,event).await
                    };
                    if applied.is_err() {
                        session.refresh=true;
                        break
                    }
                    if session.snapshot {
                        session.refresh=true;
                        if session.changed && !is_runner {
                            session.publish(&tx).await?;
                        }
                        break
                    }
                    connection=receive(socket);
                }
                _=sleep_until(flush),if pending=>{
                    if let Some(replay) = replay.as_mut().filter(|replay| replay.pending()) {
                        let Ok(page) = api.page(None).await else {
                            session.refresh=true;
                            break
                        };
                        let reset = replay.catch_up(&mut session, page, &mut jobs, &tx).await?;
                        if reset {
                            connection = connect(api.clone(), session.cursor, Duration::ZERO);
                        }
                    }
                    session.publish(&tx).await?;
                    flush=Instant::now()+FLUSH_INTERVAL;
                }
            }
        }
    }
}

pub(crate) fn backoff(failures: &mut u32) -> Duration {
    let delay = Duration::from_millis(300 << (*failures).min(5));
    *failures = failures.saturating_add(1);
    delay
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{assistant, page, patch};
    use serde_json::json;

    fn session() -> Session {
        let mut s = Session::default();
        s.install(page(vec![assistant("turn", 0)], 9, Some("1")));
        s.changed = false;
        s
    }

    fn event(id: u64, kind: &str, payload: Value) -> Event {
        serde_json::from_value(
            json!({"id":id,"kind":kind,"previousEventId":id-1,"payload":payload}),
        )
        .unwrap()
    }

    #[tokio::test]
    async fn replay_and_streaming_coalesce_without_spamming_the_chat_host() {
        let (tx, rx) = async_channel::bounded(8);
        let mut s = session();
        s.apply(event(10, "session.output", patch("m", 10, "Hi", 0, 2)))
            .unwrap();
        s.apply(event(10, "session.output", patch("m", 10, "stale", 0, 5)))
            .unwrap();
        s.apply(event(11, "session.output", patch("m", 10, "!", 2, 3)))
            .unwrap();
        s.apply(event(11, "keepalive", json!({}))).unwrap();
        s.publish(&tx).await.unwrap();
        let Update::History(history) = rx.try_recv().unwrap() else {
            panic!()
        };
        assert_eq!(history.turns[0].response().unwrap().1.text, "Hi!");
        assert!(rx.is_empty());
        s.apply(event(
            12,
            "session.updated",
            json!({"sessionUpdate":"usage_update"}),
        ))
        .unwrap();
        s.apply(event(13, "session.queue.updated", json!({"queue":[]})))
            .unwrap();
        s.apply(event(
            14,
            "session.output",
            json!({"sessionUpdate":"config_option_update"}),
        ))
        .unwrap();
        s.publish(&tx).await.unwrap();
        assert!(matches!(rx.try_recv(), Ok(Update::RefreshSession)));
        assert!(rx.is_empty());
        assert!(!s.snapshot);
        assert_eq!(s.cursor, 14);
    }

    #[test]
    fn gaps_and_server_resets_require_an_authoritative_page() {
        let mut s = session();
        assert!(
            s.apply(event(11, "session.output", patch("m", 10, "Hi", 0, 2)))
                .is_err()
        );
        assert_eq!(s.cursor, 9);
        s.apply(event(8, "keepalive", json!({}))).unwrap();
        assert!(s.snapshot);
        s.install(page(vec![assistant("turn", 0)], 12, None));
        assert!(!s.snapshot);
        s.apply(event(12, "snapshot_required", json!({}))).unwrap();
        assert!(s.snapshot);
    }

    #[test]
    fn question_and_lifecycle_updates_refresh_both_state_and_transcript() {
        for (kind, payload) in [
            ("session.output", json!({"sessionUpdate":"question"})),
            (
                "session.output",
                json!({"sessionUpdate":"question_resolved"}),
            ),
            ("session.output", json!({"role":"user","startsTurn":true})),
            ("session.updated", json!({"turnState":"ended"})),
            ("session.error", json!({"message":"Disconnected"})),
        ] {
            let mut s = session();
            s.apply(event(10, kind, payload)).unwrap();
            assert!(s.snapshot && s.refresh);
        }
    }

    #[test]
    fn pagination_does_not_advance_the_socket_or_install_a_stale_page() {
        let mut s = session();
        let request = Request::Older("1".into());
        s.finish(
            &request,
            Ok(Loaded::Older(page(vec![assistant("old", 0)], 30, None))),
        )
        .unwrap();
        assert_eq!(s.cursor, 9);
        s.changed = false;
        s.finish(
            &request,
            Ok(Loaded::Older(page(vec![], 35, Some("invalid")))),
        )
        .unwrap();
        assert!(!s.changed);
        assert!(s.history.before.is_none());
    }
}

#[cfg(test)]
mod question_events {
    use super::*;
    use crate::{
        rows::{Disclosure, Line, timeline},
        tests::{assistant, page},
    };
    use serde_json::json;

    #[test]
    fn an_answer_arrives_before_the_next_history_page_and_survives_a_tail_only_refresh() {
        let mut s = Session::default();
        s.install(page(
            vec![assistant("turn", 1), assistant("newer", 2)],
            8,
            None,
        ));
        let mut question = json!({
            "chatItemId":"turn","sessionUpdate":"question","questionId":"request",
            "questions":[{"id":"branch","question":"Target?","options":[],"allowsOther":true}]
        });
        let event = |id, payload| Event {
            id,
            subject_id: "session".into(),
            previous_event_id: None,
            kind: "session.output".into(),
            payload,
            ..Event::default()
        };
        s.apply(event(9, question.clone())).unwrap();
        let rows = timeline(&s.history, &Disclosure::default());
        assert_eq!(rows.first().unwrap().id(), "question:request");
        assert!(!s.history.turns[0].item.is_generating);
        question["sessionUpdate"] = "question_resolved".into();
        question["outcome"] = "answered".into();
        question["answers"] = json!({"branch":{"answers":["main"]}});
        s.apply(event(10, question)).unwrap();
        s.install(page(vec![assistant("newer", 2)], 10, Some("before")));
        let rows = timeline(&s.history, &Disclosure::default());
        let Line::Interaction(row) = &rows[0] else {
            panic!("expected the answer at the original position")
        };
        assert!(
            matches!(&row.content, crate::interaction::Content::Summary(answer)
            if answer.title == "Answered 1 question" && answer.lines[0].answer == "main")
        );
        assert!(s.history.questions.current().is_none());
    }
}
