use super::{Bot, BotTranscriptEvent, DebugSection, Navigation};
use serde_json::json;

fn navigation() -> Navigation {
    serde_json::from_value(json!({
        "eventCursor": 1, "checkouts": [], "panes": [],
        "projects": [{"id": "project", "name": "Bot", "isBot": true, "locations": []}],
        "workspaces": [{
            "id": "workspace", "serverId": "desk", "projectId": "project", "name": "Bot",
            "mainSessionId": "root", "handle": "bot", "isArchived": false, "createdAt": ""
        }],
        "sessions": [
            {"id": "root", "projectId": "project", "workspaceId": "workspace",
             "title": "Bot", "harnessId": "codex", "createdAt": ""},
            {"id": "child", "projectId": "project", "workspaceId": "workspace",
             "title": "Agent", "harnessId": "codex", "createdAt": "",
             "createdByAgentId": "root", "createdByAgentMachineId": "desk"}
        ]
    }))
    .unwrap()
}

fn roster() -> Vec<Bot> {
    serde_json::from_value(json!([{
        "serverId": "desk", "workspaceId": "WORKSPACE", "sessionId": "root", "isArchived": false
    }]))
    .unwrap()
}

#[test]
fn developer_mode_requires_current_ownership_and_invalidates_stale_actions() {
    let nav = navigation();
    let target = BotTranscriptEvent::candidate("desk", &nav, "workspace", Some("ROOT")).unwrap();
    let mut debug = DebugSection::default();
    assert!(debug.set_candidate(Some(target.clone())));
    assert!(debug.target().is_none());
    assert!(debug.set_enabled(true));
    assert!(debug.transcript().is_none());
    debug.verify(&target, "workspace", &roster());
    assert_eq!(
        debug.transcript(),
        Some(&BotTranscriptEvent {
            server_id: "desk".into(),
            session_id: "root".into(),
        })
    );
    assert!(!debug.set_enabled(true));
    assert!(!debug.set_candidate(Some(target.clone())));
    assert_eq!(debug.transcript(), Some(&target));

    debug.hide();
    assert!(debug.transcript().is_none());
    debug.verify(&target, "workspace", &roster());
    assert_eq!(debug.transcript(), Some(&target));

    assert!(debug.set_enabled(false));
    debug.verify(&target, "workspace", &roster());
    assert!(debug.transcript().is_none());
    assert!(debug.set_enabled(true));
    assert!(debug.transcript().is_none());
    debug.verify(&target, "workspace", &roster());
    assert_eq!(debug.transcript(), Some(&target));
    debug.verify(&target, "workspace", &[]);
    assert!(debug.transcript().is_none());
}

#[test]
fn inspecting_a_child_in_the_same_project_revokes_the_bot_action() {
    let nav = navigation();
    let candidate = |id| BotTranscriptEvent::candidate("desk", &nav, "workspace", Some(id));
    let root = candidate("root").unwrap();
    let mut debug = DebugSection::default();
    debug.set_enabled(true);
    debug.set_candidate(Some(root.clone()));
    debug.verify(&root, "workspace", &roster());
    assert_eq!(debug.transcript(), Some(&root));

    let child = candidate("child").unwrap();
    assert!(debug.set_candidate(Some(child.clone())));
    assert!(debug.transcript().is_none());
    debug.verify(&root, "workspace", &roster());
    assert!(debug.transcript().is_none());
    debug.verify(&child, "workspace", &roster());
    assert!(debug.transcript().is_none());
}

#[test]
fn matching_ids_on_another_server_or_workspace_do_not_authorize_the_transcript() {
    let mut nav = navigation();
    let candidate =
        |nav: &Navigation| BotTranscriptEvent::candidate("desk", nav, "workspace", Some("root"));
    let mut debug = DebugSection::default();
    debug.set_enabled(true);
    let root = candidate(&nav).unwrap();
    debug.set_candidate(Some(root.clone()));
    let mut bots = roster();
    bots[0].server_id = "peer".into();
    debug.verify(&root, "workspace", &bots);
    assert!(debug.transcript().is_none());
    debug.verify(&root, "other", &roster());
    assert!(debug.transcript().is_none());
    debug.verify(&root, "workspace", &roster());
    assert_eq!(debug.transcript(), Some(&root));

    nav.projects[0].is_bot = false;
    assert!(debug.set_candidate(candidate(&nav)));
    assert!(debug.transcript().is_none());
    nav.projects[0].is_bot = true;
    nav.workspaces[0].server_id = "peer".into();
    assert!(candidate(&nav).is_none());
}

#[test]
fn an_open_viewer_requires_a_live_bot_in_the_original_workspace_on_the_same_machine() {
    let mut nav = navigation();
    let target = BotTranscriptEvent::candidate("desk", &nav, "workspace", Some("root")).unwrap();
    assert!(target.matches_workspace("desk", &nav, "workspace"));
    assert!(!target.matches_workspace("other", &nav, "workspace"));
    assert!(!target.matches_workspace("desk", &nav, "other"));
    nav.sessions[0].is_archived = true;
    assert!(!target.matches_workspace("desk", &nav, "workspace"));
    nav.sessions[0].is_archived = false;
    nav.workspaces[0].is_archived = true;
    assert!(!target.matches_workspace("desk", &nav, "workspace"));
    nav.workspaces[0].is_archived = false;
    nav.projects[0].is_bot = false;
    assert!(!target.matches_workspace("desk", &nav, "workspace"));
}
