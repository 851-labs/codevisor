use super::{Activity, Attention, Bot, Motion, Navigation};
use desktop_core::navigation::Navigation as Verified;
use serde_json::{Value, json};

const SESSION: &str = "aaaaaaaa-0000-4000-8000-000000000001";

fn bot() -> Bot {
    serde_json::from_value(json!({
        "id":"bot", "serverId":"desk", "name":"Bot", "harnessId":"cli",
        "sessionId":SESSION, "workspaceId":"home", "createdAt":"",
        "configSelections":{"model":"saved"}
    }))
    .unwrap()
}

fn navigation() -> Verified {
    serde_json::from_value(payload()).unwrap()
}

fn payload() -> Value {
    json!({
        "eventCursor":1, "checkouts":[],
        "projects":[
            {"id":"Bots", "name":"Bot", "locations":[], "isBot":true},
            {"id":"code", "name":"Code", "locations":[]}
        ],
        "sessions":[
            {
                "id":SESSION.to_ascii_uppercase(), "serverId":"desk", "projectId":"bots",
                "workspaceId":"HOME", "harnessId":"cli", "title":"Bot", "createdAt":""
            },
            {
                "id":"other", "serverId":"desk", "projectId":"code", "workspaceId":"work",
                "harnessId":"cli", "title":"Other", "createdAt":""
            }
        ],
        "workspaces":[
            {
                "id":"Home", "serverId":"desk", "projectId":"BOTS", "mainSessionId":SESSION,
                "name":"Bot", "handle":"bot", "isArchived":false, "createdAt":"",
                "sidebarPosition":"0000000000003", "sidebarOrderRevision":7
            },
            {
                "id":"work", "serverId":"desk", "projectId":"code", "mainSessionId":"other",
                "name":"Other", "handle":"other", "isArchived":false, "createdAt":""
            }
        ],
        "panes":[{
            "id":"tab", "workspaceId":"work", "providerId":"codevisor", "paneType":"chat",
            "title":"Other", "revision":1, "createdAt":""
        }]
    })
}

#[test]
fn verified_and_standalone_navigation_apply_the_same_session_to_a_refreshed_roster() {
    let mut data = payload();
    let chat = &mut data["sessions"][0];
    chat["latestBotMessage"] = json!({"text":"  Ready\n now  "});
    chat["pendingPlanApproval"] = json!(true);
    chat["talkingToAgent"] = json!(true);
    chat["sidebarState"] = json!("inProgress");
    chat["latestAttentionSequence"] = json!(23);
    chat["unreadCount"] = json!(2);
    chat["configSelections"] = json!({"model":"live-model"});

    let standalone: Navigation = serde_json::from_value(data.clone()).unwrap();
    let verified = Navigation::from_verified(&serde_json::from_value(data).unwrap());
    for projection in [&standalone, &verified] {
        check_roster_refresh(projection);
    }
}

fn check_roster_refresh(projection: &Navigation) {
    for name in ["Bot", "Renamed"] {
        let mut current = bot();
        current.name = name.into();
        projection
            .verify("desk", std::slice::from_ref(&current))
            .unwrap();
        let snapshot = projection.snapshot("desk", vec![current]);
        let conversation = &snapshot.conversations[0];
        assert_eq!(conversation.bot.name, name);
        assert_eq!(conversation.preview, "Ready now");
        assert_eq!(conversation.activity, Activity::NeedsInput);
        assert_eq!(
            conversation.motion(false, snapshot.agents.iter()),
            Motion::Calling
        );
        assert_eq!(
            conversation.attention,
            Some(Attention {
                unread: true,
                sequence: 23
            })
        );
        assert_eq!(conversation.position, "0000000000003");
        assert_eq!(conversation.revision, 7);
        assert_eq!(conversation.bot.config_selections["model"], "live-model");
        assert!(!format!("{:?}", conversation.bot).contains("live-model"));
    }
}

#[test]
fn an_empty_bot_keeps_saved_settings_until_the_session_explicitly_replaces_them() {
    let mut nav = navigation();
    nav.sessions[0].server_id = None;
    nav.sessions[0].workspace_id = None;
    nav.workspaces[0].main_session_id = None;
    nav.workspaces[0].sidebar_order_revision = None;
    let original = Navigation::from_verified(&nav);
    original.verify("desk", &[bot()]).unwrap();
    let snapshot = original.snapshot("desk", vec![bot()]);
    let conversation = &snapshot.conversations[0];
    assert_eq!(conversation.revision, 1);
    assert_eq!(conversation.preview, "No messages yet");
    assert_eq!(
        conversation.attention,
        Some(Attention {
            unread: false,
            sequence: 0
        })
    );
    assert_eq!(
        conversation.motion(false, snapshot.agents.iter()),
        Motion::Idle
    );
    assert_eq!(conversation.bot.config_selections["model"], "saved");

    nav.sessions[0].config_selections = Some(Default::default());
    let updated = Navigation::from_verified(&nav);
    assert!(original != updated);
    assert!(
        updated.snapshot("desk", vec![bot()]).conversations[0]
            .bot
            .config_selections
            .is_empty()
    );
}

#[test]
fn code_activity_and_navigation_order_do_not_invalidate_a_bot_preview() {
    let mut nav = navigation();
    nav.projects[0].is_bot = false;
    nav.sessions[0].latest_bot_message = Some(
        serde_json::from_value(json!({
            "text":" ", "attachmentNames":["first.png","other.png"]
        }))
        .unwrap(),
    );
    let original = Navigation::from_verified(&nav);
    nav.event_cursor += 1;
    nav.sessions[0].title = "Renamed".into();
    let code = &mut nav.sessions[1];
    code.sidebar_state = "inProgress".into();
    code.config_selections = Some(serde_json::from_value(json!({"model":"new"})).unwrap());
    code.action_required = true;
    code.unread_count += 1;
    nav.workspaces[1].sidebar_order_revision = Some(12);
    nav.workspaces[1].name = "New workspace".into();
    nav.panes.clear();
    nav.sessions.reverse();
    nav.workspaces.reverse();
    let projected = Navigation::from_verified(&nav);
    assert!(original == projected);
    assert_eq!(
        projected.snapshot("desk", vec![bot()]).conversations[0].preview,
        "Attachment: first.png"
    );

    nav.workspaces[1].sidebar_order_revision = Some(8);
    assert!(projected != Navigation::from_verified(&nav));
}

#[test]
fn a_peer_without_bots_only_contributes_live_attached_activity_to_the_qualified_parent() {
    let mut nav = navigation();
    nav.sessions[0].latest_bot_message =
        Some(serde_json::from_value(json!({"text":"Done"})).unwrap());
    let snapshot = Navigation::from_verified(&nav).snapshot("desk", vec![bot()]);
    let mut peer = Verified::default();
    let mut helper = nav.sessions.pop().unwrap();
    helper.server_id = Some("worker".into());
    helper.created_by_agent_id = Some(SESSION.to_ascii_uppercase());
    helper.created_by_agent_machine_id = Some("desk".into());
    helper.sidebar_state = "inProgress".into();
    peer.sessions.push(helper);
    let motion = |nav: &Verified| {
        let activity = Navigation::from_verified(nav).snapshot("worker", vec![]);
        snapshot.conversations[0].motion(false, activity.agents.iter())
    };
    assert_eq!(motion(&peer), Motion::Waiting);
    peer.set_sandbox_suspended(true);
    assert_eq!(motion(&peer), Motion::Sleeping);
    peer.set_sandbox_suspended(false);
    assert_eq!(motion(&peer), Motion::Waiting);
    peer.sessions[0].sidebar_state = "waitingForUser".into();
    peer.set_sandbox_suspended(true);
    assert_eq!(motion(&peer), Motion::Idle);
    peer.sessions[0].is_detached = true;
    assert_eq!(motion(&peer), Motion::Sleeping);
    peer.sessions[0].is_detached = false;
    peer.set_sandbox_suspended(false);
    peer.sessions[0].created_by_agent_machine_id = None;
    assert_eq!(motion(&peer), Motion::Sleeping);
}

#[test]
fn unrelated_projects_cannot_hide_duplicate_or_conflicting_ownership() {
    let original = Navigation::from_verified(&navigation());
    original.verify("desk", &[bot()]).unwrap();
    let rejected = |change: fn(&mut Verified)| {
        let mut nav = navigation();
        change(&mut nav);
        let projected = Navigation::from_verified(&nav);
        assert!(projected != original);
        assert!(projected.verify("desk", &[bot()]).is_err());
    };
    rejected(|nav| nav.sessions[0].server_id = Some("Desk".into()));
    rejected(|nav| nav.sessions[0].workspace_id = Some("work".into()));
    rejected(|nav| nav.workspaces[0].server_id = "other".into());
    rejected(|nav| nav.workspaces[0].main_session_id = Some("other".into()));
    rejected(|nav| {
        nav.sessions[1].id = SESSION.into();
        nav.sessions[1].workspace_id = None;
        nav.sessions[1].is_archived = true;
    });
    rejected(|nav| {
        nav.workspaces[1].id = "HOME".into();
        nav.workspaces[1].main_session_id = None;
    });
    rejected(|nav| nav.workspaces[1].main_session_id = Some(SESSION.to_ascii_uppercase()));
    rejected(|nav| {
        nav.sessions.clear();
        nav.workspaces.remove(0);
        nav.workspaces[0].main_session_id = Some(SESSION.into());
    });
}

#[test]
fn suspension_stops_the_typing_indicator_without_losing_attention_or_advancing_history() {
    let mut nav = navigation();
    nav.sessions[0].sidebar_state = "inProgress".into();
    nav.sessions[0].talking_to_agent = true;
    let before = Navigation::from_verified(&nav);
    let project = |nav: &Verified| {
        Navigation::from_verified(nav)
            .snapshot("desk", vec![bot()])
            .conversations
            .remove(0)
    };
    assert_eq!(
        project(&nav).motion(false, std::iter::empty()),
        Motion::Calling
    );
    nav.set_sandbox_suspended(true);
    assert_ne!(
        project(&nav).motion(false, std::iter::empty()),
        Motion::Calling
    );
    assert_eq!(project(&nav).activity, Activity::Idle);
    assert!(Navigation::from_verified(&nav) != before);
    nav.sessions[0].action_required = true;
    assert_eq!(project(&nav).activity, Activity::NeedsInput);
    nav.sessions[0].action_required = false;
    nav.set_sandbox_suspended(false);
    assert!(Navigation::from_verified(&nav) == before);
}
