use super::*;
use crate::conversation::Navigation;
use desktop_core::Client;
use serde_json::json;

fn connection() -> ConnectionId {
    Client::worktree(6701, 1, "test".into())
        .unwrap()
        .connection_id()
}

fn destination(connection: ConnectionId) -> BotDestination<'static> {
    BotDestination {
        machine_id: "desk",
        machine_name: "Studio",
        connection,
        is_archived: false,
        id: "rover",
        name: "Rover",
        session_id: "chat",
    }
}

fn roster() -> Roster {
    let mut roster = Roster::default();
    let nav = Navigation::from_verified(&Default::default());
    for (machine, symbol) in [("desk", "hammer"), ("peer", "brain")] {
        let bot = serde_json::from_value(json!({
            "id": "rover", "serverId": machine, "name": "Renamed", "symbolName": symbol,
            "sessionId": "chat", "workspaceId": "home", "harnessId": "cli", "createdAt": ""
        }))
        .unwrap();
        roster.replace(machine, nav.snapshot(machine, vec![bot]));
    }
    roster
}

#[test]
fn destination_identity_survives_renames_but_requires_an_exact_current_route_and_session() {
    let roster = roster();
    let original = connection();
    let key = destination(original).identity();
    let bot = roster.current_bot(&key, original).unwrap();
    assert_eq!(bot.name, "Renamed");
    assert_eq!(bot.server_id, "desk");
    assert!(roster.current_bot(&key, connection()).is_none());

    for (machine_id, id, session_id) in [
        ("DESK", "rover", "chat"),
        ("desk", "ROVER", "chat"),
        ("desk", "rover", "CHAT"),
        ("desk", "other", "chat"),
        ("desk", "rover", "other"),
    ] {
        let stale = BotIdentity {
            machine_id: machine_id.into(),
            id: id.into(),
            session_id: session_id.into(),
            connection: original,
        };
        assert!(roster.current_bot(&stale, original).is_none(), "{stale:?}");
    }
}

#[test]
fn ambiguous_bot_or_session_ownership_on_one_machine_cannot_supply_an_avatar() {
    let mut roster = roster();
    let key = destination(connection()).identity();
    let source = roster.by_id("desk|rover").unwrap().clone();
    for (id, session) in [("rover", "chat"), ("ROVER", "new"), ("other", "CHAT")] {
        let mut duplicate = source.clone();
        duplicate.bot.id = id.into();
        duplicate.bot.session_id = session.into();
        duplicate.bot.workspace_id = "another".into();
        roster.conversations.push(duplicate);
        assert!(roster.current_bot(&key, key.connection).is_none());
        roster.conversations.pop();
    }
    assert!(roster.current_bot(&key, key.connection).is_some());
}

#[test]
fn fallback_uses_the_live_symbol_only_while_the_bot_is_active_and_valid() {
    let mut roster = roster();
    let key = destination(connection()).identity();
    let fallback = |roster: &Roster| {
        roster
            .current_bot(&key, key.connection)
            .map(Bot::avatar_symbol)
    };
    assert!(matches!(fallback(&roster), Some(IconName::Hammer)));
    let index = roster
        .conversations
        .iter()
        .position(|c| c.bot.server_id == "desk")
        .unwrap();
    roster.conversations[index].bot.symbol_name = None;
    assert!(matches!(fallback(&roster), Some(IconName::Sparkles)));

    roster.conversations[index].bot.is_archived = true;
    assert!(fallback(&roster).is_none());
    roster.conversations[index].bot.is_archived = false;
    roster.conversations[index].bot.workspace_id.clear();
    assert!(fallback(&roster).is_none());
    roster.remove("desk");
    assert!(fallback(&roster).is_none());
}
