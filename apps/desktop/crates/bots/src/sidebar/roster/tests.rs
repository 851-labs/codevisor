use super::*;
use crate::conversation::{Activity, Motion};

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
                "workspaceId": format!("w{id}"), "isArchived": matches!(id, "d" | "e"),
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
            {"id": "WB", "createdAt": "", "sidebarPosition": "0000000000001"},
            {"id": "wa", "createdAt": "", "sidebarPosition": "0000000000003", "sidebarOrderRevision": 7},
            {"id": "wc", "createdAt": "", "sidebarPosition": "0000000000002"}
        ]
    })).unwrap();
    Roster {
        conversations: nav.conversations(bots),
        sections: Sections::default(),
    }
}

#[test]
fn previews_and_attention_use_the_matching_session_and_only_attached_agents() {
    let roster = roster();
    let a = roster.by_id("a").unwrap();
    assert_eq!(a.preview, "Hello everyone");
    assert_eq!(a.motion(false), Motion::Waiting);
    assert_eq!(a.motion(true), Motion::Watching);
    let attention = a.attention.unwrap();
    assert!(attention.unread);
    assert_eq!(attention.sequence, 19);
    let b = roster.by_id("b").unwrap();
    assert_eq!(b.preview, "Attachment: first.png");
    assert_eq!(b.motion(false), Motion::Sleeping);
    let c = roster.by_id("c").unwrap();
    assert_eq!(c.activity, Activity::Failed);
    assert_eq!(c.motion(true), Motion::Calling);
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
    assert!(r.placement("a", "c", true).unwrap().is_none());
    let change = r.placement("a", "b", true).unwrap().unwrap();
    let order = change.order.unwrap();
    assert_eq!(order.workspace, "wa");
    let body = order.body();
    assert_eq!(body["sidebarOrder"]["expectedRevision"], 7);
    let position = body["sidebarOrder"]["position"].as_str().unwrap();
    assert!("0000000000001" < position && position < "0000000000002");
    assert!(r.placement("d", "b", false).unwrap().is_none());
}
