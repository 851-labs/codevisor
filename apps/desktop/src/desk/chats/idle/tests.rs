use super::{LIMIT, Session, oldest, quiet};
use std::time::{Duration, Instant};

fn summary() -> Session {
    serde_json::from_value(serde_json::json!({
        "id":"a","projectId":"p","title":"Conversation","harnessId":"codex","sidebarState":"idle",
        "createdAt":"2026-12-24T00:00:00Z"
    }))
    .unwrap()
}

#[test]
fn navigation_activity_overrides_a_quiet_detail_response() {
    let mut chat = summary();
    assert!(quiet(&chat));
    chat.sidebar_state = "unread".into();
    assert!(quiet(&chat));
    for state in ["inProgress", "waitingForUser", "resuming", "unknown"] {
        chat.sidebar_state = state.into();
        assert!(!quiet(&chat));
    }
    for chat in [
        Session {
            is_archived: true,
            ..summary()
        },
        Session {
            action_required: true,
            ..summary()
        },
        Session {
            pending_plan_approval: true,
            ..summary()
        },
        Session {
            talking_to_agent: true,
            ..summary()
        },
    ] {
        assert!(!quiet(&chat));
    }
}

#[test]
fn only_chats_beyond_the_twelve_most_recent_idle_views_are_released() {
    let now = Instant::now();
    assert_eq!(LIMIT, 12);
    let candidates = (1..=17)
        .rev()
        .filter(|&id| id != 1 && id != 17)
        .map(|id| (now + Duration::from_millis(id), id));
    assert_eq!(oldest(candidates.collect()).collect::<Vec<_>>(), [2, 3, 4]);
    for count in [0, 1, LIMIT] {
        assert_eq!(oldest((0..count).map(|i| (now, i)).collect()).next(), None);
    }
}

#[test]
fn revisiting_a_chat_keeps_it_even_when_another_machine_has_the_same_session() {
    let now = Instant::now();
    let mut chats = vec![(now, (1, "same")), (now, (2, "same"))];
    chats.extend((3..=13).map(|i| (now + Duration::from_secs(i), (i, "other"))));
    chats[0].0 = now + Duration::from_secs(20);
    assert_eq!(oldest(chats).collect::<Vec<_>>(), [(2, "same")]);
}
