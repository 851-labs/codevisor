use super::*;
use desktop_notifications::ChatAttentionKind::{ActionRequired, Finished};
use serde_json::json;

fn session() -> Session {
    serde_json::from_value(json!({
        "id":"chat","projectId":"project","title":"Test","harnessId":"h","createdAt":"",
        "latestBotMessage":{"text":"Reply","attachmentNames":["design.png"]}
    }))
    .unwrap()
}

fn notice(kind: ChatAttentionKind) -> Announcement {
    Announcement {
        id: "chat".into(),
        kind,
    }
}

#[test]
fn finished_replies_include_the_latest_message_but_questions_do_not() {
    let chat = session();
    let event = notice(Finished)
        .event("owner", &chat, Presence::Closed)
        .unwrap();
    assert_eq!(event.server_id, "owner");
    assert_eq!(event.session_id, "chat");
    let message = event.bot_message.unwrap();
    assert_eq!(message.text, "Reply");
    assert_eq!(message.attachment_names, ["design.png"]);
    assert!(
        notice(ActionRequired)
            .event("owner", &chat, Presence::Open)
            .unwrap()
            .bot_message
            .is_none()
    );
}

#[test]
fn focused_chats_are_silent_and_only_visible_attached_agents_are_followed() {
    for kind in [Finished, ActionRequired] {
        let announce = notice(kind);
        let mut chat = session();
        assert!(announce.event("owner", &chat, Presence::Focused).is_none());
        chat.forked_from_agent_id = Some("source".into());
        assert!(announce.event("owner", &chat, Presence::Closed).is_some());
        chat.created_by_agent_id = Some("owner".into());
        assert!(announce.event("owner", &chat, Presence::Closed).is_none());
        assert!(announce.event("owner", &chat, Presence::Open).is_some());
        assert!(announce.event("owner", &chat, Presence::Focused).is_none());
        chat.is_detached = true;
        assert!(announce.event("owner", &chat, Presence::Closed).is_some());
    }
}
