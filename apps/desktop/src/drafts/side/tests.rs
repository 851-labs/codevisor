use super::*;
use serde_json::json;

fn side() -> Navigation {
    serde_json::from_value(json!({
        "eventCursor":1,"checkouts":[],
        "projects":[{"id":"project","name":"Code","locations":[]}],
        "workspaces":[{"id":"workspace","projectId":"project","name":"New Chat","serverId":"host","isArchived":false,"handle":"chat","createdAt":"now"}],
        "panes":[{"id":"reopened","workspaceId":"workspace","providerId":"codevisor","paneType":"chat","title":"New Chat","resourceId":"session","resourceKind":"session","revision":1,"createdAt":"now"}],
        "sessions":[{"id":"session","projectId":"project","workspaceId":"workspace","harnessId":"test","serverId":"host","agentSessionId":"","title":"New Chat","createdAt":"now"}],
    })).unwrap()
}

fn saved(text: &str) -> LaunchDraft {
    serde_json::from_value(json!({"text":text,"identity":{
        "session":"session","workspace":"workspace","project":"project","message":"first","action":"send","progress":"Starting"
    }})).unwrap()
}

#[test]
fn only_an_active_local_workspace_can_resume_its_deferred_chat() {
    let mut nav = side();
    let eligible =
        |nav: &Navigation| local_session(nav, "host", &nav.panes[0], &nav.workspaces[0]).is_some();
    assert!(eligible(&nav));
    nav.panes[0].resource_server_id = Some("other".into());
    assert!(!eligible(&nav));
    nav.panes[0].resource_server_id = Some("host".into());
    assert!(eligible(&nav));
    nav.sessions[0].workspace_id = Some("other".into());
    assert!(!eligible(&nav));
    nav.sessions[0].workspace_id = Some("workspace".into());
    nav.sessions[0].is_archived = true;
    assert!(!eligible(&nav));
    nav.sessions[0].is_archived = false;
    nav.projects[0].is_bot = true;
    assert!(!eligible(&nav));
    nav.projects[0].is_bot = false;
    nav.workspaces[0].is_archived = true;
    assert!(!eligible(&nav));
}

#[test]
fn restoration_never_takes_a_visible_pane_or_picks_between_conflicting_notes() {
    let target = Target {
        storage: "owner",
        legacy: "old",
        pane: "reopened",
        session: "session",
    };
    let mut db = Database::new();
    db.entry("old".into())
        .or_default()
        .panes
        .insert("before".into(), saved("one"));
    assert!(target.take_previous(&mut db, |id| id == "before").is_none());
    db.entry("owner".into())
        .or_default()
        .panes
        .insert("second".into(), saved("two"));
    assert!(target.take_previous(&mut db, |_| false).is_none());
    db.get_mut("old").unwrap().panes.clear();
    db.get_mut("owner")
        .unwrap()
        .panes
        .insert("reopened".into(), saved("newer"));
    assert!(target.take_previous(&mut db, |_| false).is_none());
    db.get_mut("owner")
        .unwrap()
        .panes
        .insert("reopened".into(), saved(""));
    let recovered = target.take_previous(&mut db, |_| false).unwrap();
    assert_eq!(recovered.text, "two");
    assert!(!db["owner"].panes.contains_key("second"));
}

#[tokio::test]
async fn reopening_then_starting_elsewhere_preserves_the_same_attachment_through_restart()
-> anyhow::Result<()> {
    let temp = tempfile::tempdir()?;
    let nav = side();
    let (store, writer) = Drafts::load(temp.path())?;
    let mut draft = saved("unsent");
    let file = desktop_chat::staging::StagedFile {
        id: uuid::Uuid::new_v4(),
        name: "notes.txt".into(),
    };
    let folder = store.attachments.join(file.id.to_string());
    std::fs::create_dir_all(&folder)?;
    let path = folder.join(&file.name);
    std::fs::write(&path, b"original")?;
    draft.files.push(file.clone());
    store.save_launcher("legacy", Some("before"), Some(draft));
    store.save_launcher("scope", Some("reopened"), Some(saved("")));
    store.restore_side("scope", "legacy", &nav.panes[0], &nav.sessions[0], &nav);
    assert!(store.launcher("legacy", Some("before")).is_none());
    let restored = store.launcher("scope", Some("reopened")).unwrap();
    assert_eq!(restored.text, "unsent");
    assert_eq!(restored.files, std::slice::from_ref(&file));
    store.continue_side("scope", "reopened", "storage", "other", "scope");
    assert!(store.launcher("scope", Some("reopened")).is_some());
    let prior = ComposerDraft::unsent("prior".into(), false, &[], "scope");
    store.save_chat("storage", "session", &prior);
    store.continue_side("scope", "reopened", "storage", "session", "scope");
    assert_eq!(store.chat("storage", "session"), Some(prior));
    assert!(store.launcher("scope", Some("reopened")).is_some());
    store.save_chat("storage", "session", &ComposerDraft::default());
    store.continue_side("scope", "reopened", "storage", "session", "scope");
    assert!(store.launcher("scope", Some("reopened")).is_none());
    store.checkpoint().await?;
    drop(store);
    writer.await?;
    let (mut reloaded, writer) = Drafts::load(temp.path())?;
    assert_eq!(
        reloaded.chat("storage", "session"),
        Some(restored.follow_up("scope"))
    );
    assert_eq!(std::fs::read(&path)?, b"original");
    assert!(!reloaded.may_discard_attachment(file.id));
    let old = reloaded.clone();
    reloaded.clear()?;
    old.save_launcher("scope", Some("before"), Some(restored));
    old.restore_side("scope", "legacy", &nav.panes[0], &nav.sessions[0], &nav);
    assert!(reloaded.launcher("scope", Some("reopened")).is_none());
    assert!(reloaded.chat("storage", "session").is_none());
    reloaded.cleared().await?;
    drop(old);
    drop(reloaded);
    writer.await?;
    Ok(())
}
