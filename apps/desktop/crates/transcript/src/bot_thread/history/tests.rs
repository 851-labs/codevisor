use super::Log;
use crate::{
    bot_history::{Layout, copy_text},
    bot_thread::{
        contract::{Bot, Details, Messages, Thread},
        live::{Change, Cursor},
    },
    find_index::Index,
    rows::{Disclosure, Kind, Line, bot_timeline},
};
use serde_json::{Value, from_value, json};

fn owner() -> Value {
    json!({"kind":"bot","botId":"bot","agentId":"session","name":"Guide"})
}

fn agent() -> Value {
    json!({"kind":"agent","agentId":"worker","machineId":"remote","harnessId":"codex","name":"Worker"})
}

fn thread(peer: Value) -> Details {
    let bot: Bot = from_value(json!({
        "id":"bot","sessionId":"session","name":"Guide","serverId":"server"
    }))
    .unwrap();
    let roster: Thread = from_value(json!({
        "threadId":"thread","participants":[peer,owner()]
    }))
    .unwrap();
    Details::verified(&bot, &[], roster).unwrap()
}

fn message(sequence: u64, from: Value, text: &str) -> Value {
    json!({
        "id":format!("message-{sequence}"),"threadId":"thread","sequence":sequence,
        "from":from,"text":text,"createdAt":"2026-01-02T00:00:00Z"
    })
}

fn page(messages: Vec<Value>, more: bool) -> Messages {
    from_value(json!({"messages":messages,"hasMore":more})).unwrap()
}

fn lines(log: &Log) -> Vec<Line> {
    bot_timeline(
        &log.history(),
        &Default::default(),
        &Disclosure::default(),
        false,
    )
}

#[test]
fn paging_preserves_the_selected_match_across_live_delivery_and_replay() {
    let details = thread(agent());
    let mut log = Log::default();
    log.merge(
        &details,
        page(vec![message(2, owner(), "Café café")], true),
        None,
    )
    .unwrap();
    let initial = lines(&log);
    assert_eq!(initial[0].message().unwrap().kind, Kind::Older);
    let (index, mut found) = Index::default().search(&initial, "cafe", 0);
    found.advance(1);

    let posted = || from_value(message(3, agent(), "Cafe")).unwrap();
    assert!(log.posted(&details, posted()).unwrap());
    assert!(!log.posted(&details, posted()).unwrap());
    assert_eq!(log.history().before.as_deref(), Some("2"));
    log.merge(
        &details,
        page(vec![message(1, owner(), "Cafe")], false),
        Some(2),
    )
    .unwrap();
    assert_eq!(log.cursor(), None);
    let loaded = lines(&log);
    assert_eq!(loaded.len(), 3);
    let (_, mut current) = index.search(&loaded, "cafe", 0);
    assert!(current.preserve(&found));
    assert_eq!((current.count, current.active), (4, 2));
    assert_eq!(current.current().unwrap().id, loaded[1].id());
    assert_eq!(Layout::at(&loaded, 1).unwrap().name, None);
    assert_eq!(Layout::at(&loaded, 2).unwrap().name, Some("Worker"));
}

#[test]
fn invalid_pages_and_live_gaps_leave_the_last_good_history_intact() {
    let details = thread(agent());
    let mut log = Log::default();
    log.merge(
        &details,
        page(vec![message(3, owner(), "latest")], true),
        None,
    )
    .unwrap();
    let mut wrong_thread = message(2, agent(), "elsewhere");
    wrong_thread["threadId"] = json!("another");
    let mut other = agent();
    other["machineId"] = json!("other");
    for invalid in [
        wrong_thread,
        message(2, other, "unexpected"),
        message(3, owner(), "overlap"),
    ] {
        let mixed = page(vec![message(1, owner(), "first"), invalid], false);
        assert!(log.merge(&details, mixed, Some(3)).is_err());
    }
    let skipped = from_value(message(5, agent(), "skipped")).unwrap();
    assert!(log.posted(&details, skipped).is_err());
    assert_eq!(log.cursor(), Some(3));
    assert_eq!(log.history().turns.len(), 1);
    assert_eq!(lines(&log)[1].message().unwrap().text(), Some("latest"));
}

#[test]
fn reconnect_overlaps_the_latest_page_without_losing_loaded_history() {
    let details = thread(agent());
    let mut log = Log::default();
    let mut latest = Log::default();
    log.merge(
        &details,
        page(
            vec![message(1, agent(), "one"), message(2, owner(), "two")],
            false,
        ),
        None,
    )
    .unwrap();
    latest
        .merge(
            &details,
            page(
                vec![message(2, owner(), "two"), message(3, agent(), "three")],
                true,
            ),
            None,
        )
        .unwrap();
    log.join(latest);
    let loaded = lines(&log);
    let texts: Vec<_> = loaded
        .iter()
        .filter_map(Line::message)
        .filter_map(|row| row.text())
        .collect();
    assert_eq!(texts, ["one", "two", "three"]);
    assert_eq!(log.cursor(), None);
}

#[test]
fn bubble_parts_share_one_author_and_timestamp_until_a_gap_exceeds_fifteen_minutes() {
    let details = thread(agent());
    let body = "Résumé\n\n> quote\n\n```rust\nlet n = 1;\n```";
    let mut same = message(2, agent(), "same group");
    same["createdAt"] = json!("2026-01-02T00:15:00Z");
    let mut later = message(3, agent(), "new group");
    later["createdAt"] = json!("2026-01-02T00:30:01Z");
    let mut log = Log::default();
    log.merge(
        &details,
        page(vec![message(1, agent(), body), same, later], false),
        None,
    )
    .unwrap();
    let rows = lines(&log);
    let copied: Vec<_> = rows
        .iter()
        .filter_map(Line::message)
        .map(copy_text)
        .collect();
    assert_eq!(
        copied,
        ["Résumé", "> quote", "let n = 1;", "same group", "new group"]
    );
    let groups: Vec<_> = (0..rows.len())
        .map(|i| {
            let layout = Layout::at(&rows, i).unwrap();
            (layout.name, layout.timestamp.is_some(), layout.tail)
        })
        .collect();
    assert_eq!(
        groups,
        [
            (Some("Worker"), true, false),
            (None, false, false),
            (None, false, false),
            (None, false, true),
            (Some("Worker"), true, true)
        ]
    );
}

#[test]
fn voice_chat_uses_opposite_sides_without_author_labels_or_avatars() {
    let voice =
        json!({"kind":"agent","agentId":"5CA11ED0-0000-4000-8000-000000000001","name":"Voice"});
    let details = thread(voice.clone());
    let mut log = Log::default();
    let page = page(
        vec![message(1, voice, "question"), message(2, owner(), "answer")],
        false,
    );
    log.merge(&details, page, None).unwrap();
    let rows = lines(&log);
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].message().unwrap().kind, Kind::User);
    assert!(matches!(
        rows[1].message().unwrap().kind,
        Kind::Fragment(..)
    ));
    for i in 0..2 {
        let layout = Layout::at(&rows, i).unwrap();
        assert!(layout.author.is_none() && layout.name.is_none() && layout.tail);
    }
}

#[test]
fn socket_tracks_global_continuity_but_only_delivers_the_open_thread() {
    let details = thread(agent());
    let mut cursor = Cursor::default();
    let mut decode = |id: u64, previous: Option<u64>, kind: &str, subject: &str, payload: Value| {
        let frame = json!({
            "id":id,"previousEventId":previous,"serverId":"server",
            "kind":kind,"subjectId":subject,"payload":payload
        });
        cursor.decode(&serde_json::to_vec(&frame).unwrap(), &details)
    };
    assert!(matches!(
        decode(0, None, "keepalive", "", json!({})),
        Ok(Change::None)
    ));
    assert!(matches!(
        decode(100, Some(99), "thread.message", "other", json!({})),
        Ok(Change::None)
    ));
    let payload = json!({"message":message(1, agent(), "new")});
    assert!(matches!(
        decode(102, Some(100), "thread.message", "thread", payload),
        Ok(Change::Posted(posted)) if posted.text == "new"
    ));
    assert!(decode(104, Some(103), "thread.message", "other", json!({})).is_err());
    assert!(matches!(
        decode(104, None, "snapshot_required", "", json!({})),
        Ok(Change::Reload)
    ));
    assert!(matches!(
        decode(105, Some(102), "bot.updated", "bot", json!({})),
        Ok(Change::Reload)
    ));
}

#[test]
fn reopens_with_retained_pages_and_catches_up_after_101_missed_messages() {
    use crate::bot_thread::Recent;
    use std::sync::Arc;
    let details = Arc::new(thread(agent()));
    let batch = |range: std::ops::RangeInclusive<u64>| {
        let more = *range.start() > 1;
        page(range.map(|n| message(n, agent(), "same")).collect(), more)
    };
    let mut log = Log::default();
    log.merge(&details, batch(101..=150), None).unwrap();
    log.merge(&details, batch(51..=100), Some(101)).unwrap();
    let mut recent = Recent::default();
    recent.remember(details.clone(), &log.history());
    assert!(recent.take("another").is_none());
    let mut saved = recent.take("thread").unwrap();
    assert!(recent.take("thread").is_none());
    assert!(saved.thread.same_thread(&details));
    let mut incoming = Log::default();
    incoming.merge(&details, batch(202..=251), None).unwrap();
    assert_eq!(saved.log.needs_earlier(&incoming), Some(202));
    incoming
        .merge(&details, batch(152..=201), Some(202))
        .unwrap();
    assert_eq!(saved.log.needs_earlier(&incoming), Some(152));
    incoming
        .merge(&details, batch(102..=151), Some(152))
        .unwrap();
    assert_eq!(saved.log.needs_earlier(&incoming), None);
    saved.log.join(incoming);
    assert_eq!(saved.log.cursor(), Some(51));
    assert_eq!(saved.log.len(), 201);
    saved.log.merge(&details, batch(1..=50), Some(51)).unwrap();
    assert_eq!(saved.log.cursor(), None);
    assert_eq!(saved.log.len(), 251);
    assert!(
        saved
            .log
            .history()
            .turns
            .iter()
            .enumerate()
            .all(|(index, turn)| turn.item.sequence == index as u64 + 1)
    );
}

#[test]
fn thread_history_can_follow_a_rename_but_not_a_replacement() {
    let initial = thread(agent());
    let mut changed = agent();
    changed["name"] = json!("Renamed");
    let mut renamed = thread(changed);
    renamed.bot.name = "Renamed bot".into();
    assert!(initial.same_thread(&renamed));
    renamed.peer.agent_id = "replacement".into();
    assert!(!initial.same_thread(&renamed));
    let mut other = thread(agent());
    other.peer.machine_id = Some("new".into());
    assert!(!initial.same_thread(&other));
    let mut other = thread(agent());
    other.bot.server_id = "other".into();
    assert!(!initial.same_thread(&other));
    let mut other = thread(agent());
    other.bot.session_id = "later".into();
    assert!(!initial.same_thread(&other));
    let mut foreign = owner();
    foreign["machineId"] = json!("unexpected");
    let forged = from_value(message(1, foreign, "unrelated")).unwrap();
    assert!(!initial.accepts(&forged));
}

#[test]
fn conflicting_sequences_ids_and_skipped_pages_cannot_corrupt_the_reader() {
    let details = thread(agent());
    let mut log = Log::default();
    log.merge(&details, page(vec![message(6, agent(), "end")], true), None)
        .unwrap();
    let mut conflict = message(6, agent(), "conflict");
    conflict["id"] = json!("new");
    assert!(log.posted(&details, from_value(conflict).unwrap()).is_err());
    let mut duplicate = message(5, owner(), "new");
    duplicate["id"] = json!("message-6");
    let mut next = duplicate.clone();
    next["sequence"] = json!(7);
    assert!(log.posted(&details, from_value(next).unwrap()).is_err());
    let fifth = message(5, owner(), "new");
    let mut copy = fifth.clone();
    copy["sequence"] = json!(4);
    for invalid in [
        vec![duplicate],
        vec![message(4, owner(), "gap")],
        vec![message(2, owner(), "skipped"), fifth.clone()],
        vec![copy, fifth.clone()],
        vec![fifth.clone(), fifth.clone()],
        vec![],
    ] {
        assert!(log.merge(&details, page(invalid, false), Some(6)).is_err());
        assert_eq!(log.len(), 1);
        assert_eq!(log.cursor(), Some(6));
    }
    let mut replacement = Log::default();
    let mut unrelated = message(6, owner(), "replacement");
    unrelated["id"] = json!("other");
    replacement
        .merge(&details, page(vec![unrelated], true), None)
        .unwrap();
    log.merge(&details, page(vec![fifth], true), Some(6))
        .unwrap();
    log.join(replacement);
    assert_eq!(log.len(), 1);
    assert_eq!(log.cursor(), Some(6));
}

#[test]
fn retaining_only_the_recent_tail_keeps_an_older_cursor() {
    use crate::bot_thread::Recent;
    let details = std::sync::Arc::new(thread(agent()));
    let mut log = Log::default();
    log.merge(
        &details,
        page(
            (1..=520).map(|s| message(s, agent(), "text")).collect(),
            false,
        ),
        None,
    )
    .unwrap();
    let mut recent = Recent::default();
    recent.remember(details, &log.history());
    let saved = recent.take("thread").unwrap();
    assert_eq!(saved.log.len(), 512);
    assert_eq!(saved.log.cursor(), Some(9));
}
