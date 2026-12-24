use super::*;
use serde_json::json;

fn fixture() -> (Pane, Page, Page, Session) {
    let pane = serde_json::from_value(
        json!({"id":"primary","workspaceId":"workspace","providerId":"codevisor","paneType":"chat",
        "resourceKind":"session","resourceId":"home","title":"Bot","revision":5,"createdAt":"",
        "metadata":"private","liveTitle":"Bot activity","checkoutId":"local"}),
    )
    .unwrap();
    let home = Page {
        server: "desktop".into(),
        session: "home".into(),
    };
    let page = Page {
        server: "laptop".into(),
        session: "child".into(),
    };
    let chat=serde_json::from_value(json!({"id":"child","title":"Review changes","projectId":"work","harnessId":"h","createdAt":""})).unwrap();
    (pane, home, page, chat)
}

#[test]
fn an_agent_reuses_the_container_without_retargeting_the_stored_pane() {
    let (primary, home, mut page, chat) = fixture();
    let view = presentation(&primary, &home, &page, &chat).unwrap();
    assert_eq!(view.id, "primary");
    assert_eq!(view.workspace_id, "workspace");
    assert_eq!(view.title, "Review changes");
    assert_eq!(view.session_id(), Some("child"));
    assert_eq!(view.resource_server_id.as_deref(), Some("laptop"));
    assert!(view.checkout_id.is_none() && view.metadata.is_none() && view.live_title.is_none());
    assert_eq!(primary.session_id(), Some("home"));
    assert_eq!(primary.metadata.as_deref(), Some("private"));
    page.server = home.server.clone();
    assert!(
        presentation(&primary, &home, &page, &chat)
            .unwrap()
            .resource_server_id
            .is_none()
    );
}

#[test]
fn only_a_listed_active_attached_agent_can_replace_its_own_bot_conversation() {
    let (mut primary, home, page, mut chat) = fixture();
    let mut nav = Navigation {
        sessions: vec![chat.clone()],
        ..Default::default()
    };
    assert!(listed(&nav, &page).is_none());
    nav.projects
        .push(serde_json::from_value(json!({"id":"work","name":"Client","locations":[]})).unwrap());
    assert!(listed(&nav, &page).is_some());
    chat.is_detached = true;
    assert!(presentation(&primary, &home, &page, &chat).is_none());
    chat.is_detached = false;
    chat.is_archived = true;
    assert!(presentation(&primary, &home, &page, &chat).is_none());
    chat.is_archived = false;
    primary.resource_server_id = Some("wrong".into());
    assert!(presentation(&primary, &home, &page, &chat).is_none());
    primary.resource_server_id = None;
    primary.resource_id = Some("other".into());
    assert!(presentation(&primary, &home, &page, &chat).is_none());
}

#[test]
fn a_bot_page_hides_other_splits_only_for_its_own_workspace() {
    let mut saved = Layout::default();
    saved.reconcile_bot(["main", "terminal", "side"], Some("main"));
    saved.select("terminal");
    let mut pages = Pages::default();
    pages.present(Some(("cedar", "main")));
    let active = pages.layout("cedar").unwrap();
    assert_eq!(
        active.active(),
        Some(&crate::layout::Tree::Leaf("main".into()))
    );
    assert_eq!(active.focus, "main");
    assert!(pages.layout("willow").is_none());
    pages.present(Some(("willow", "shared")));
    assert_eq!(pages.layout("willow").unwrap().focus, "shared");
    assert!(pages.layout("cedar").is_none());
    pages.present(None);
    let restored = pages.layout("cedar").unwrap_or(&saved);
    assert_eq!(restored.focus, "terminal");
    for id in ["main", "terminal", "side"] {
        assert!(restored.active().unwrap().contains(id));
    }
}
