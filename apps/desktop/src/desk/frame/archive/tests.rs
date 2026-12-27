use super::*;
use serde_json::json;

const CHAT: Uuid = Uuid::from_u128(0xab);
const PANE: Uuid = Uuid::from_u128(0xcd);

fn archived() -> Navigation {
    let main = Uuid::from_u128(1);
    serde_json::from_value(json!({
        "eventCursor": 3,
        "checkouts": [],
        "projects": [{"id":"p","name":"Project","locations":[]}],
        "workspaces": [{"id":"w","serverId":"dev","projectId":"p","name":"Notes",
            "handle":"notes","mainSessionId":main,"isArchived":true,"createdAt":"1"}],
        "sessions": [
            {"id":main,"serverId":"dev","workspaceId":"w","projectId":"p","title":"Main",
                "isArchived":true,"agentSessionId":"first","harnessId":"local","createdAt":"1"},
            {"id":CHAT,"serverId":"dev","workspaceId":"w","projectId":"p","title":"Side",
                "isArchived":true,"agentSessionId":"second","harnessId":"local","createdAt":"2"}
        ],
        "panes": [
            {"id":Uuid::from_u128(2),"workspaceId":"w","providerId":"codevisor","paneType":"chat",
                "title":"Main","resourceKind":"session","resourceId":main,"revision":1,"createdAt":"1"},
            {"id":PANE,"workspaceId":"w","providerId":"codevisor","paneType":"chat",
                "title":"Side","resourceKind":"session","resourceId":CHAT,"revision":1,"createdAt":"2"}
        ]
    })).unwrap()
}

#[test]
fn history_follows_the_requested_pane_even_with_another_primary_chat() {
    let mut nav = archived();
    nav.panes[1].id = PANE.to_string().to_ascii_uppercase();
    nav.panes[1].resource_server_id = Some("dev".into());
    let target = ArchiveTarget::resolve(&nav, "dev", PANE).unwrap();
    assert_eq!(target.pane, &nav.panes[1]);
    assert_eq!(target.history, Some(nav.sessions[1].id.as_str()));
    assert!(ArchiveTarget::resolve(&nav, "dev", CHAT).is_err());
    assert!(super::super::destination(&nav, "dev", CHAT).is_err());

    nav.sessions[1].agent_session_id = Some(String::new());
    assert_eq!(
        ArchiveTarget::resolve(&nav, "dev", PANE).unwrap().history,
        None
    );
    nav.sessions.pop();
    assert!(ArchiveTarget::resolve(&nav, "dev", PANE).is_err());
}

#[test]
fn placeholders_never_borrow_history_from_the_archived_main_chat() {
    let mut nav = archived();
    nav.sessions.pop();
    for kind in ["terminal", "new-tab", "file"] {
        let pane = &mut nav.panes[1];
        pane.pane_type = kind.into();
        pane.resource_kind = None;
        pane.resource_id = None;
        let target = ArchiveTarget::resolve(&nav, "dev", PANE).unwrap();
        assert_eq!(target.pane.pane_type, kind);
        assert_eq!(target.history, None);
    }
}

#[test]
fn archive_selection_rejects_ambiguous_moved_or_unarchived_records() {
    let original = archived();
    assert!(ArchiveTarget::resolve(&original, "dev", PANE).is_ok());
    for change in [
        |nav: &mut Navigation| nav.panes[1].resource_server_id = Some("peer".into()),
        |nav: &mut Navigation| nav.panes[1].provider_id = "other".into(),
        |nav: &mut Navigation| nav.panes[1].resource_kind = None,
        |nav: &mut Navigation| nav.panes[1].workspace_id = "other".into(),
        |nav: &mut Navigation| nav.workspaces[0].is_archived = false,
        |nav: &mut Navigation| nav.workspaces[0].server_id = "peer".into(),
        |nav: &mut Navigation| nav.projects[0].is_bot = true,
        |nav: &mut Navigation| nav.projects.clear(),
        |nav: &mut Navigation| nav.sessions[1].server_id = None,
        |nav: &mut Navigation| nav.sessions[1].server_id = Some("peer".into()),
        |nav: &mut Navigation| nav.sessions[1].project_id = "other".into(),
        |nav: &mut Navigation| nav.sessions[1].workspace_id = Some("other".into()),
        |nav: &mut Navigation| nav.sessions[1].is_archived = false,
        |nav: &mut Navigation| nav.sessions[0].id = CHAT.to_string().to_ascii_uppercase(),
        |nav: &mut Navigation| nav.panes[0].id = PANE.to_string().to_ascii_uppercase(),
        |nav: &mut Navigation| nav.workspaces.push(nav.workspaces[0].clone()),
        |nav: &mut Navigation| nav.projects.push(nav.projects[0].clone()),
    ] {
        let mut nav = original.clone();
        change(&mut nav);
        assert!(
            ArchiveTarget::resolve(&nav, "dev", PANE).is_err(),
            "{nav:?}"
        );
    }
}
