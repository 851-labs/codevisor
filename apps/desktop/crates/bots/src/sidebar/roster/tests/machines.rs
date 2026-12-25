use super::*;

fn combined() -> Roster {
    let mut combined = Roster::default();
    for machine in ["remote", "local"] {
        let mut bots = roster().conversations;
        for conversation in &mut bots {
            conversation.bot.server_id = machine.into();
            if machine == "remote" {
                conversation.preview = "Remote preview".into();
            }
        }
        combined.replace(
            machine,
            Snapshot {
                conversations: bots,
                ..Snapshot::default()
            },
        );
    }
    combined
}

#[test]
fn same_ids_on_two_machines_do_not_cross_select_step_or_archive() {
    let roster = combined();
    let mut display = Display::new("local");
    display.select(Some(qualified("remote", "SB")));
    let rows = roster.rows(&display);
    assert_eq!(rows.iter().filter(|&&row| row == Row::Archived).count(), 1);
    assert_eq!(roster.by_id("remote|B").unwrap().preview, "Remote preview");
    assert!(!display.selected(roster.by_session("local|sb").unwrap()));
    assert!(display.selected(roster.by_session("remote|sb").unwrap()));
    assert_eq!(
        roster.step(&rows, &display, -1).as_deref(),
        Some("local|sb")
    );
    assert_eq!(
        roster.replacement(&rows, "remote|b").as_deref(),
        Some("local|sc")
    );
    assert_eq!(
        roster.replacement(&rows, "local|b").as_deref(),
        Some("remote|sb")
    );
    assert!(roster.ambiguous_member(roster.by_session("local|sb").unwrap()));
    assert_eq!(
        roster
            .choices()
            .into_iter()
            .map(|c| c.id)
            .collect::<Vec<_>>(),
        [
            "local|b", "remote|b", "local|c", "remote|c", "local|a", "remote|a"
        ]
    );
}

#[test]
fn deep_links_and_archive_lookup_require_an_unambiguous_origin() {
    let mut r = combined();
    assert!(r.resolve_session(None, "sd").is_none());
    assert!(r.resolve_session(Some("LOCAL"), "sd").is_none());
    assert!(r.resolve_session(Some("missing"), "sd").is_none());
    assert!(r.resolve_session(Some(""), "local|sd").is_none());
    let mut restored = r.by_id("remote|d").unwrap().bot.clone();
    restored.is_archived = false;
    r.conversations
        .iter_mut()
        .find(|c| c.bot.matches("remote|d"))
        .unwrap()
        .update_bot(restored);
    assert!(!r.resolve_session(Some("remote"), "SD").unwrap().is_archived);
    assert!(r.resolve_session(Some("local"), "sd").unwrap().is_archived);
    r.remove("remote");
    assert!(r.resolve_session(Some("remote"), "sd").is_none());
    assert_eq!(r.resolve_session(None, "sd").unwrap().server_id, "local");
}

#[test]
fn profile_selection_restores_the_peer_or_the_legacy_home_without_matching_another_copy() {
    let roster = combined();
    let mut display = Display::new("local");
    display.select(Some("remote|sa".into()));
    assert!(display.remember(&roster));
    assert_eq!(
        Display::new("local")
            .restore(display.preferences.clone(), &roster)
            .as_deref(),
        Some("remote|sa")
    );
    display.select(Some("local|sa".into()));
    assert!(display.remember(&roster));
    assert_eq!(display.preferences.last_bot_id.as_deref(), Some("a"));
    assert_eq!(
        Display::new("local")
            .restore(display.preferences, &roster)
            .as_deref(),
        Some("local|sa")
    );
}

#[test]
fn window_selection_loads_disclosures_without_opening_a_saved_or_default_bot() {
    let roster = combined();
    let mut display = Display::new("local");
    display.window_selection = true;
    let section = Uuid::from_u128(17);
    for (saved, expected) in [
        ("remote|A", Some("remote|sa")),
        ("B", Some("local|sb")),
        ("remote|d", None),
        ("e", None),
        ("gone|a", None),
        ("REMOTE|a", None),
        ("remote|local|a", None),
    ] {
        let prefs = Preferences {
            last_bot_id: Some(saved.into()),
            collapsed: [section].into(),
            archived_expanded: true,
        };
        assert!(display.restore(prefs, &roster).is_none());
        assert!(display.selected.is_none());
        assert_eq!(
            display.saved_bot(&roster).map(Bot::session_key).as_deref(),
            expected
        );
        assert!(display.preferences.collapsed.contains(&section));
        assert!(display.preferences.archived_expanded);
    }
}

#[test]
fn window_navigation_survives_late_preferences_and_remounts_without_reviving_retired_bots() {
    let mut display = Display::new("local");
    display.window_selection = true;
    let mut roster = Roster::default();
    assert!(display.saved_bot(&roster).is_none());
    display.select(Some("local|sc".into()));
    let prefs = Preferences {
        last_bot_id: Some("remote|a".into()),
        ..Preferences::default()
    };
    assert!(display.restore(prefs, &roster).is_none());
    assert!(display.saved_bot(&roster).is_none());
    roster = combined();
    display.begin_mode();
    assert!(display.selected(roster.by_session("local|sc").unwrap()));
    assert_eq!(display.saved_bot(&roster).unwrap().key(), "remote|a");
    roster.remove("remote");
    assert!(display.saved_bot(&roster).is_none());
    display.reset_home("next");
    assert!(display.restore(Preferences::default(), &roster).is_none());
    assert!(display.selected.is_none());
}

#[test]
fn explicit_archival_replaces_only_the_still_selected_bot_in_both_modes() {
    let roster = combined();
    let mut display = Display::new("local");
    let archived = roster.by_session("remote|sd").unwrap();
    display.select(Some("local|sd".into()));
    assert!(!display.should_replace(archived));
    display.select(Some("remote|sd".into()));
    assert!(display.should_replace(archived));
    display.window_selection = true;
    assert!(display.should_replace(archived));
    display.select(Some("local|sc".into()));
    assert!(!display.should_replace(archived));
    assert!(!display.remember(&roster));
    assert!(display.preferences.last_bot_id.is_none());
}

#[test]
fn active_destinations_break_position_ties_by_machine_then_bot_id() {
    let mut roster = combined();
    for conversation in &mut roster.conversations {
        if conversation.bot.id == "a" {
            conversation.position = "0000000000002".into();
        }
    }
    roster.sort();
    assert_eq!(
        roster.active().map(Bot::key).collect::<Vec<_>>(),
        [
            "local|b", "remote|b", "local|a", "local|c", "remote|a", "remote|c"
        ]
    );
}

#[test]
fn a_changed_bot_identity_or_unrelated_navigation_cannot_authorize_actions() {
    use crate::conversation::verify_bots;
    let bot = combined().by_id("remote|b").unwrap().bot.clone();
    let bots = std::slice::from_ref(&bot);
    assert!(verify_bots("remote", bots).is_ok());
    assert!(verify_bots("local", bots).is_err());
    let mut other = bot.clone();
    other.session_id = "different".into();
    assert!(bot.require_current(&other).is_err());
    assert!(verify_bots("remote", &[bot.clone(), other]).is_err());
    for session in [
        json!({"id":"sb", "serverId":"local"}),
        json!({"id":"sb", "workspaceId":"wrong"}),
    ] {
        let nav: Navigation =
            serde_json::from_value(json!({"sessions":[session],"workspaces":[]})).unwrap();
        assert!(nav.verify("remote", bots).is_err());
    }
    let nav: Navigation = serde_json::from_value(json!({
        "sessions": [],
        "workspaces": [
            {"id":bot.workspace_id,"createdAt":"","mainSessionId":"sb"},
            {"id":"alias","createdAt":"","mainSessionId":"SB"}
        ]
    }))
    .unwrap();
    assert!(nav.verify("remote", bots).is_err());
}

#[test]
fn activity_from_a_peer_without_bots_only_affects_the_qualified_parent_until_disconnect() {
    let mut r = combined();
    let worker: Navigation = serde_json::from_value(json!({
        "workspaces":[],
        "sessions":[
            {"id":"agent","serverId":"worker","createdByAgentId":"SB","createdByAgentMachineId":"remote","sidebarState":"inProgress"},
            {"id":"foreign","serverId":"other","createdByAgentId":"sb","createdByAgentMachineId":"local","sidebarState":"inProgress"},
            {"id":"unowned","createdByAgentId":"sb","sidebarState":"inProgress"}
        ]
    })).unwrap();
    let motion = |roster: &Roster, key: &str| roster.motion(roster.by_id(key).unwrap(), false);
    assert!(r.needs_activity("worker"));
    r.replace("worker", worker.snapshot("worker", vec![]));
    assert!(!r.needs_activity("worker"));
    assert_eq!(motion(&r, "local|b"), Motion::Sleeping);
    assert_eq!(motion(&r, "remote|b"), Motion::Waiting);
    r.remove("worker");
    assert_eq!(motion(&r, "remote|b"), Motion::Sleeping);
}

#[test]
fn selected_home_requires_the_parent_workspace_on_the_selected_machine() {
    let mut roster = combined();
    let mut display = Display::new("local");
    let mut home: desktop_core::navigation::Workspace = serde_json::from_value(json!({
        "id": workspace("B"), "projectId": "bot", "serverId": "remote", "mainSessionId": "SB",
        "name": "Bot", "handle": "bot", "createdAt": "", "isArchived": false
    }))
    .unwrap();
    assert!(roster.selected_home(&display, &home).is_none());
    display.select(Some(qualified("local", "sb")));
    assert!(roster.selected_home(&display, &home).is_none());
    display.select(Some(qualified("remote", "sb")));
    let bot = roster.selected_home(&display, &home).unwrap();
    assert_eq!((bot.id.as_str(), bot.server_id.as_str()), ("b", "remote"));
    home.id = workspace("a");
    assert!(roster.selected_home(&display, &home).is_none());
    home.id = workspace("b");
    home.main_session_id = Some("helper".into());
    assert!(roster.selected_home(&display, &home).is_none());
    home.main_session_id = Some("sb".into());
    home.is_archived = true;
    assert!(roster.selected_home(&display, &home).is_none());
    home.is_archived = false;
    let item = roster
        .conversations
        .iter_mut()
        .find(|c| c.bot.owns("remote|sb"))
        .unwrap();
    item.bot.project_id = "another".into();
    assert!(roster.selected_home(&display, &home).is_none());
    home.project_id = "ANOTHER".into();
    assert!(roster.selected_home(&display, &home).is_some());
    display.select(Some(qualified("remote", "sd")));
    home.id = workspace("d");
    home.main_session_id = Some("sd".into());
    assert!(roster.selected_home(&display, &home).is_none());
}
