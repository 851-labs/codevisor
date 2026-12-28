mod machines;

use super::*;
use crate::conversation::{Activity, Motion, Navigation};
use serde_json::json;

fn workspace(id: &str) -> String {
    format!("00000000-0000-4000-8000-00000000000{id}")
}

fn roster() -> Roster {
    let bots = ["a", "b", "c", "d", "e"]
        .into_iter()
        .map(|id| {
            let created = if id == "e" {
                "2026-02-01T00:00:00Z"
            } else {
                "2026-01-01T00:00:00Z"
            };
            serde_json::from_value(json!({
                "id": id, "name": id, "harnessId": "cli", "sessionId": format!("s{id}"),
                "workspaceId": workspace(id), "isArchived": matches!(id, "d" | "e"),
                "createdAt": created
            }))
            .unwrap()
        })
        .collect();
    let nav: Navigation = serde_json::from_value(json!({
        "sessions": [
            {
                "id": "SA",
                "latestBotMessage": {"text": "  Hello\n   everyone  ", "attachmentNames": ["ignored"]},
                "unreadCount": 2,
                "latestAttentionSequence": 19
            },
            {
                "id": "sb",
                "latestBotMessage": {"text": " ", "attachmentNames": ["first.png", "second.png"]}
            },
            {
                "id": "sc",
                "sidebarState": "inProgress",
                "talkingToAgent": true,
                "actionRequired": true,
                "hasUnreadError": true
            },
            {"id": "sd", "sidebarState": "inProgress", "actionRequired": true},
            {"id": "se", "sidebarState": "inProgress"},
            {"id": "agent", "createdByAgentId": "sa", "sidebarState": "inProgress"},
            {
                "id": "detached",
                "createdByAgentId": "sb",
                "sidebarState": "inProgress",
                "isDetached": true
            },
            {
                "id": "archived",
                "createdByAgentId": "sb",
                "sidebarState": "waitingForUser",
                "isArchived": true
            }
        ],
        "workspaces": [
            {"id": workspace("B"), "createdAt": "", "sidebarPosition": "0000000000001"},
            {"id": workspace("a"), "createdAt": "", "sidebarPosition": "0000000000003", "sidebarOrderRevision": 7},
            {"id": workspace("c"), "createdAt": "", "sidebarPosition": "0000000000002"}
        ]
    })).unwrap();
    let mut roster = Roster::default();
    roster.replace("", nav.snapshot("", bots));
    roster
}

#[test]
fn previews_and_attention_use_the_matching_session_and_only_attached_agents() {
    let roster = roster();
    let a = roster.by_id("a").unwrap();
    assert_eq!(a.preview, "Hello everyone");
    assert_eq!(roster.motion(a, false), Motion::Waiting);
    assert_eq!(roster.motion(a, true), Motion::Watching);
    let attention = a.attention.unwrap();
    assert!(attention.unread);
    assert_eq!(attention.sequence, 19);
    let b = roster.by_id("b").unwrap();
    assert_eq!(b.preview, "Attachment: first.png");
    assert_eq!(roster.motion(b, false), Motion::Sleeping);
    let c = roster.by_id("c").unwrap();
    assert_eq!(c.activity, Activity::Failed);
    assert_eq!(roster.motion(c, true), Motion::Calling);
    assert_eq!(roster.by_id("d").unwrap().activity, Activity::NeedsInput);
    assert_eq!(roster.by_id("e").unwrap().activity, Activity::Working);
}

#[test]
fn collapsed_archive_keeps_selection_and_stepping_skips_headers() {
    let r = roster();
    let mut display = Display {
        selected: Some("sd".into()),
        ..Default::default()
    };
    let rows = r.rows(&display);
    let ids = |rows: Vec<Row>| {
        rows.into_iter()
            .filter_map(|row| r.bot(row).map(|b| b.id.clone()))
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(rows.clone()), ["b", "c", "a", "d"]);
    assert_eq!(r.step(&rows, &display, 1).as_deref(), Some("sb"));
    assert_eq!(r.replacement(&rows, "a").as_deref(), Some("sc"));
    assert_eq!(r.replacement(&rows, "b").as_deref(), Some("sc"));
    display.toggle(Row::Archived);
    assert_eq!(ids(r.rows(&display)), ["b", "c", "a", "e", "d"]);
}

#[test]
fn a_drag_reorders_the_home_workspace_against_its_observed_revision() {
    let r = roster();
    let rows = r.rows(&Display::default());
    let place = |moving, anchor: &str, after| {
        let at = rows
            .iter()
            .position(|&row| {
                r.bot(row)
                    .is_some_and(|bot| bot.id.eq_ignore_ascii_case(anchor))
            })
            .unwrap();
        r.placement(&rows, moving, BotDrop::Insert { anchor: at, after })
            .unwrap()
    };
    assert!(place("a", "c", true).is_none());
    let change = place("a", "b", true).unwrap();
    let order = change.order.unwrap();
    assert_eq!(order.workspace, workspace("a"));
    let body = order.body();
    assert_eq!(body["sidebarOrder"]["expectedRevision"], 7);
    let position = body["sidebarOrder"]["position"].as_str().unwrap();
    assert!("0000000000001" < position && position < "0000000000002");
    assert!(place("d", "b", false).is_none());
    assert!(place("A", "a", true).is_none());
    assert!(place("A", "B", false).is_some());
}

#[test]
fn waiting_sidebar_state_alone_does_not_replace_a_preview_with_an_action_prompt() {
    let bot = roster().by_id("a").unwrap().bot.clone();
    let nav: Navigation = serde_json::from_value(json!({
        "workspaces": [],
        "sessions": [{
            "id":bot.session_id, "sidebarState":"waitingForUser","actionRequired":false,
            "latestBotMessage":{"text":"Ready when you are"}
        }]
    }))
    .unwrap();
    let conversation = nav.snapshot("", vec![bot]).conversations.pop().unwrap();
    assert_eq!(conversation.activity, Activity::Idle);
    assert_eq!(conversation.preview, "Ready when you are");
}

pub(in crate::sidebar) const WORK: Uuid = Uuid::from_u128(1);
pub(in crate::sidebar) const EMPTY: Uuid = Uuid::from_u128(2);

pub(in crate::sidebar) fn grouped() -> Roster {
    let mut r = roster();
    let stamp = json!({"wallMs":12,"counter":1});
    r.sections = serde_json::from_value(json!({"entries":[
        {"key":format!("section:{WORK}"), "value":{"position":"0000000000001","name":"Work"},"timestamp":stamp},
        {"key":format!("section:{EMPTY}"),"value":{"position":"0000000000002","name":"Empty"},"timestamp":stamp},
        {"key":"member:A","value":{"section":WORK},"timestamp":stamp},
        {"key":"member:b","value":{"section":WORK},"timestamp":stamp},
        {"key":"member:d","value":{"section":WORK},"timestamp":stamp}
    ]})).unwrap();
    r
}

#[test]
fn restoring_keeps_only_the_selected_member_in_a_collapsed_section_and_skips_headers() {
    let r = grouped();
    let mut display = Display::default();
    let stale = Uuid::from_u128(7);
    let prefs = Preferences {
        last_bot_id: Some("A".into()),
        collapsed: [WORK, stale].into(),
        archived_expanded: true,
    };
    assert_eq!(display.restore(prefs, &r).as_deref(), Some("sa"));
    assert!(display.prune(&r.sections));
    assert!(display.remember(&r));
    assert_eq!(display.preferences.collapsed, [WORK].into());
    assert_eq!(
        r.choices()
            .into_iter()
            .map(|item| item.id)
            .collect::<Vec<_>>(),
        ["b", "c", "a"]
    );
    let rows = r.rows(&display);
    assert_eq!(
        rows,
        [
            Row::Bot(1),
            Row::Section(WORK),
            Row::Bot(2),
            Row::Section(EMPTY),
            Row::Archived,
            Row::Bot(3),
            Row::Bot(4)
        ]
    );
    assert_eq!(r.step(&rows, &display, 1).as_deref(), Some("se"));
    assert_eq!(r.replacement(&rows, "a").as_deref(), Some("sc"));
    display.select(Some("sc".into()));
    display.remember(&r);
    assert_eq!(display.preferences.last_bot_id.as_deref(), Some("c"));
    assert_eq!(
        r.step(&r.rows(&display), &display, 1).as_deref(),
        Some("se")
    );
    display.toggle(Row::Section(WORK));
    assert_eq!(
        r.step(&r.rows(&display), &display, 1).as_deref(),
        Some("sb")
    );
}

#[test]
fn unavailable_remembered_bots_fall_back_in_sidebar_order_without_opening_the_archive() {
    let mut r = grouped();
    for remembered in [None, Some("missing"), Some("e")] {
        let prefs = Preferences {
            last_bot_id: remembered.map(str::to_owned),
            ..Default::default()
        };
        assert_eq!(Display::default().restore(prefs, &r).as_deref(), Some("sb"));
    }
    r.conversations.retain(|c| c.bot.is_archived);
    let mut display = Display::default();
    assert!(display.restore(Preferences::default(), &r).is_none());
    assert_eq!(r.rows(&display), [Row::Archived]);
    r.conversations.clear();
    assert!(r.rows(&display).is_empty());
}

#[test]
fn late_preferences_cannot_override_an_explicit_shell_destination() {
    let r = grouped();
    for next in [None, Some("SC".to_owned())] {
        let mut display = Display::default();
        display.select(Some("sa".into()));
        display.select(next.clone());
        let prefs = Preferences {
            collapsed: [WORK].into(),
            ..Default::default()
        };
        assert!(display.restore(prefs, &r).is_none());
        assert_eq!(display.selected, next);
        assert!(display.preferences.collapsed.contains(&WORK));
    }
}

#[test]
fn a_section_outage_keeps_navigation_live_and_preserves_disclosures_until_recovery() {
    let mut r = Roster::default();
    let mut display = Display::default();
    let prefs = Preferences {
        collapsed: [WORK].into(),
        ..Default::default()
    };
    let failed = || Err(anyhow::anyhow!("offline"));
    r.replace(
        "",
        Snapshot {
            conversations: roster().conversations,
            ..Snapshot::default()
        },
    );
    assert!(r.update_sections(failed()).is_err());
    assert_eq!(display.restore(prefs, &r).as_deref(), Some("sb"));
    display.remember(&r);
    assert!(display.preferences.collapsed.contains(&WORK));
    let work = grouped();
    r.replace(
        "",
        Snapshot {
            conversations: work.conversations,
            ..Snapshot::default()
        },
    );
    r.update_sections(Ok(work.sections)).unwrap();
    assert!(!display.prune(&r.sections));
    let mut refreshed = roster();
    refreshed.conversations[0].bot.name = "New name".into();
    r.replace(
        "",
        Snapshot {
            conversations: refreshed.conversations,
            ..Snapshot::default()
        },
    );
    assert!(r.update_sections(failed()).is_err());
    assert_eq!(r.by_id("b").unwrap().bot.name, "New name");
    assert_eq!(r.sections.membership("b"), Some(WORK));
    assert!(!r.rows(&display).contains(&Row::Bot(2)));
    assert!(display.prune(&Sections::default()));
    assert!(display.preferences.collapsed.is_empty());
}

#[test]
fn stale_section_actions_cannot_assign_archived_or_missing_bots() {
    let r = grouped();
    assert!(r.move_bot("a", Some(EMPTY)).is_some());
    assert!(r.move_bot("missing", Some(EMPTY)).is_none());
    assert!(r.move_bot("d", None).is_none());
    assert!(r.move_bot("b", Some(Uuid::from_u128(7))).is_none());
    assert!(r.move_bot("A", Some(WORK)).is_none());
}

#[test]
fn dropping_a_bot_uses_the_visible_predecessor_and_preserves_order_on_header_drops() {
    let r = grouped();
    let mut display = Display::default();
    display.toggle(Row::Section(WORK));
    display.select(Some("sa".into()));
    let rows = r.rows(&display);
    let before = |row| BotDrop::Insert {
        anchor: rows.iter().position(|&target| target == row).unwrap(),
        after: false,
    };
    let move_into = r
        .placement(&rows, "c", BotDrop::Header(EMPTY))
        .unwrap()
        .unwrap();
    assert!(move_into.order.is_none());
    assert!(!move_into.changes.is_empty());
    let before_selected = r
        .placement(&rows, "c", before(Row::Bot(2)))
        .unwrap()
        .unwrap();
    assert!(!before_selected.changes.is_empty());
    assert!(before_selected.order.unwrap().position < r.by_id("b").unwrap().position);
    let ungroup = r
        .placement(&rows, "a", before(Row::Section(WORK)))
        .unwrap()
        .unwrap();
    assert!(!ungroup.changes.is_empty());
    assert!(ungroup.order.unwrap().position > r.by_id("c").unwrap().position);
    assert!(
        r.placement(&rows, "c", before(Row::Archived))
            .unwrap()
            .is_none()
    );
}

#[test]
fn a_line_after_a_collapsed_header_orders_before_hidden_members_but_a_header_drop_does_not() {
    let r = grouped();
    let mut display = Display::default();
    display.toggle(Row::Section(WORK));
    let rows = r.rows(&display);
    let place = |target| r.placement(&rows, "c", target).unwrap().unwrap();
    let header = place(BotDrop::Header(WORK));
    assert!(!header.changes.is_empty());
    assert!(header.order.is_none());

    for target in [
        BotDrop::Insert {
            anchor: 1,
            after: true,
        },
        BotDrop::Insert {
            anchor: 2,
            after: false,
        },
    ] {
        let inserted = place(target);
        assert!(!inserted.changes.is_empty());
        let order = inserted.order.unwrap();
        assert_eq!(order.workspace, workspace("c"));
        assert!(order.position.as_str() < "0000000000001");
    }
}

#[test]
fn inserting_after_a_visible_member_uses_the_next_hidden_member_as_the_upper_bound() {
    let r = grouped();
    let mut display = Display::default();
    display.toggle(Row::Section(WORK));
    display.select(Some("sb".into()));
    let rows = r.rows(&display);
    let target = BotDrop::Insert {
        anchor: 2,
        after: true,
    };
    let change = r.placement(&rows, "c", target).unwrap().unwrap();
    let position = change.order.unwrap().position;
    assert!("0000000000001" < position.as_str() && position.as_str() < "0000000000003");
}

#[test]
fn stale_anchors_and_missing_predecessors_cannot_turn_into_front_insertions() {
    let r = grouped();
    let missing = Uuid::from_u128(9);
    let target = BotDrop::Insert {
        anchor: 2,
        after: false,
    };
    for predecessor in [
        Row::Section(missing),
        Row::Bot(99),
        Row::Saved(0, 0),
        Row::Archived,
    ] {
        let rows = [Row::Bot(1), predecessor, Row::Section(EMPTY)];
        assert!(r.placement(&rows, "c", target).unwrap().is_none());
    }
    let valid = [Row::Bot(1), Row::Section(WORK), Row::Section(EMPTY)];
    assert!(r.placement(&valid, "c", target).unwrap().is_some());
    assert!(r.placement(&valid[..2], "c", target).unwrap().is_none());
    assert!(
        r.placement(&valid[..2], "c", BotDrop::Header(EMPTY))
            .unwrap()
            .is_none()
    );
    assert_eq!(r.section_index(EMPTY, WORK, false), Some(0));
    assert_eq!(r.section_index(EMPTY, WORK, true), None);
    assert_eq!(r.section_index(EMPTY, missing, false), None);
    assert_eq!(r.section_index(missing, WORK, false), None);
}

#[test]
fn a_bot_project_has_one_owner_on_its_machine_even_after_bot_archive() {
    let mut roster = roster();
    for row in &mut roster.conversations {
        row.bot.server_id = if row.bot.id == "d" { "mac" } else { "linux" }.into();
        row.bot.project_id = "Shared".into();
    }
    assert!(roster.project_bot("mac", "shared").unwrap().is_archived);
    assert!(roster.project_bot("linux", "shared").is_none());
    assert!(roster.project_bot("mac", "other").is_none());
    assert!(roster.project_bot("unknown", "shared").is_none());
    assert!(roster.project_bot("mac", "").is_none());
}
