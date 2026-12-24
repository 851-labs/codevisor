use super::*;
use crate::{
    bot_history,
    feed::{Loaded, Session},
    rows::{Disclosure, Kind, Line, bot_timeline},
    tests::{assistant, page},
};
use anyhow::Context;
use desktop_core::Client;
use serde_json::{Value, json};

fn event(sequence: u64, kind: &str) -> Value {
    json!({
        "id":format!("marker-{sequence}"), "role":"user", "origin":"event",
        "sequence":sequence, "revision":1, "isGenerating":false, "hasDetails":false,
        "createdAt":"2026-01-01T10:00:00Z",
        "text":format!(r#"<codevisor-event type="{kind}" threadId="orchid" name="Tree" to="bot">internal</codevisor-event>"#)
    })
}

fn messages(more: bool) -> bot_history::Log {
    let mut log = bot_history::Log::default();
    let data = json!({"messages":[
        {"sessionId":"chat","sequence":12,"id":"before","text":"alpha","sender":"user","createdAt":"2026-01-01T09:55:00Z"},
        {"sessionId":"chat","sequence":13,"id":"after","text":"beta","sender":"bot","createdAt":"2026-01-01T10:05:00Z"}
    ],"hasMore":more, "working":false});
    log.newest("chat", serde_json::from_value(data).unwrap())
        .unwrap();
    log
}

#[test]
fn older_thread_marker_uses_event_time_and_keeps_model_output_private() {
    let mut session = Session {
        bot: Some(messages(false)),
        ..Session::default()
    };
    let mut turn = assistant("owner", 40);
    turn["startedAt"] = "2026-01-01T10:10:00Z".into();
    session.install(page(vec![turn], 115, Some("40")));
    let request = earlier(
        &session.bot.as_ref().unwrap().messages,
        Some(&session.history),
    )
    .unwrap();
    assert_eq!(request, Request::EarlierActivity("40".into()));
    let mut hidden = assistant("private", 9);
    hidden["text"] = "never in the timeline".into();
    let mut older = page(
        vec![
            hidden,
            event(10, "session.turn_ended"),
            event(11, "thread.message"),
        ],
        120,
        None,
    );
    keep_activity(&mut older);
    session.finish(&request, Ok(Loaded::Older(older))).unwrap();
    let log = session.bot.as_ref().unwrap();
    assert_eq!(session.history.turns.len(), 2);
    assert_eq!(session.cursor, 115);
    assert_eq!(earlier(&log.messages, Some(&session.history)), None);
    let lines = bot_timeline(
        &log.messages,
        &session.history,
        &Disclosure::default(),
        true,
    );
    let rows: Vec<_> = lines.iter().filter_map(Line::message).collect();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].text(), Some("alpha"));
    assert!(
        matches!(&rows[1].kind,Kind::Event(marker) if marker.thread_id.as_deref() == Some("orchid"))
    );
    assert_eq!(rows[2].text(), Some("beta"));
}

#[test]
fn independent_cursors_follow_whichever_timeline_starts_later() {
    let mut context = History::default();
    let log = messages(true);
    let mut owner = assistant("first", 40);
    owner["startedAt"] = "2026-01-01T11:00:00Z".into();
    context.snapshot(page(vec![owner], 115, Some("40")));
    assert_eq!(
        earlier(&log.messages, Some(&context)),
        Some(Request::EarlierActivity("40".into()))
    );
    let mut early = event(11, "thread.message");
    early["createdAt"] = "2026-01-01T08:00:00Z".into();
    prepend(&mut context, page(vec![early], 120, Some("11")));
    assert_eq!(
        earlier(&log.messages, Some(&context)),
        Some(Request::Older("12".into()))
    );
    assert_eq!(
        earlier(&log.messages, None),
        Some(Request::Older("12".into()))
    );
    let visible = messages(false);
    let rows = bot_timeline(&visible.messages, &context, &Disclosure::default(), true);
    assert_eq!(rows[0].message().unwrap().kind, Kind::Older);
    assert_eq!(
        earlier(&visible.messages, Some(&context)),
        Some(Request::EarlierActivity("11".into()))
    );
}

#[test]
fn empty_activity_pages_advance_once_and_stale_pages_are_ignored() {
    let mut state = Session {
        bot: Some(messages(false)),
        ..Session::default()
    };
    state.history.before = Some("32".into());
    let mut hidden = page(vec![assistant("work", 12)], 500, Some("12"));
    keep_activity(&mut hidden);
    let request = Request::EarlierActivity("32".into());
    state.finish(&request, Ok(Loaded::Older(hidden))).unwrap();
    state
        .finish(
            &request,
            Ok(Loaded::Older(page(
                vec![event(20, "thread.message")],
                600,
                None,
            ))),
        )
        .unwrap();
    assert_eq!(state.history.before.as_deref(), Some("12"));
    assert!(state.history.turns.is_empty());
    let mut ordinary = Session::default();
    ordinary.history.before = Some("32".into());
    ordinary
        .finish(
            &request,
            Ok(Loaded::Older(page(
                vec![event(20, "thread.message")],
                120,
                None,
            ))),
        )
        .unwrap();
    assert!(ordinary.history.turns.is_empty());
}

#[tokio::test]
#[ignore = "requires a development bot session with a thread event preceding its newest turn"]
async fn loads_worktree_bot_thread_from_an_earlier_activity_page() -> Result<()> {
    let session = std::env::var("CODEVISOR_DESKTOP_TEST_SESSION")?;
    ensure!(crate::media::valid_id(&session));
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../../tmp/.codevisor/data/server-port.json");
    let record: Value = serde_json::from_slice(&std::fs::read(path)?)?;
    let port = u16::try_from(record["port"].as_u64().context("Missing port")?)?;
    let client = Client::new(&format!("http://127.0.0.1:{port}"), None)?;
    let health: Value = client.get("/v1/health").await?;
    ensure!(
        record["bootId"].is_string()
            && record["bootId"] == health["bootId"]
            && record["pid"].is_number()
            && record["pid"] == health["processId"]
    );
    client.identify(None).await?;
    client.verify_connection().await?;
    let current: Page = client
        .get(&format!(
            "/v1/sessions/{}/transcript?limit=1",
            desktop_core::segment(&session)
        ))
        .await?;
    current.validate_session(&session)?;
    let api = Api::new(client.clone(), &session, false);
    let earlier = load(
        &api,
        current
            .next_before
            .as_deref()
            .context("Missing previous activity")?,
    )
    .await?;
    let id = earlier
        .items
        .iter()
        .filter_map(EventMarker::from_item)
        .find_map(|marker| marker.thread_id)
        .context("Missing thread event")?;
    let (commands, inbox) = async_channel::unbounded();
    let (updates, events) = async_channel::bounded(8);
    let read = crate::bot_thread::run(client, session.clone(), id, None, inbox, updates);
    let check = async {
        use crate::feed::Update;
        ensure!(matches!(events.recv().await?, Update::Thread(Some(_))));
        let Update::History(history) = events.recv().await? else {
            anyhow::bail!("Missing thread messages");
        };
        ensure!(
            !history.turns.is_empty() && history.turns.iter().all(|t| t.item.session_id == session)
        );
        drop(commands);
        Ok::<_, anyhow::Error>(())
    };
    tokio::time::timeout(std::time::Duration::from_secs(30), async {
        tokio::select! {
            result = read => {result?; anyhow::bail!("Thread reader exited before delivering messages")},
            result = check => result
        }
    }).await?
}
